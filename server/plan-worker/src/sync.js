// ノートの同期のサーバー（docs/SYNC.md §18）。1 つのアカウントを 1 つの Durable Object が受け持つ。
// 置くものはアプリが暗号化したもの（サーバーは中身を読めない）。サーバーが持つのは：
//   - メールアドレスのハッシュ（アカウントの名前）。メールアドレスそのものは会員の台帳（registry.js）にだけ置く
//   - 合言葉から作った「ログインの鍵」のハッシュ（合言葉そのもの・暗号化の鍵は届かない）
//   - ログインの印（ハッシュ）・置いたものの名前と大きさ・有料版の期限
// worker.js が Cloudflare の入口で、ここは外とのやりとり（sql・bucket）を受け取って動く（テストで差し替える）
import {HttpError} from './plan.js';
import {
  CODE_PREFIX,
  PAYLOAD_BYTES,
  SIGNATURE_BYTES,
  decodePayload,
  expiresAt,
  fromBase32,
  normalizeCode
} from '../../../src/shared/plan.js';

/** 置き場の名前（アプリが使う：manifest・db・keyring・lan・f-…・c-…） */
export const NAME = /^[A-Za-z0-9._-]{1,200}$/;
/** アカウントの名前（メールアドレスのハッシュの先頭 16 バイト） */
export const ACCT = /^[0-9a-f]{32}$/;
/** ログインの鍵（scrypt の 32 バイトを base64url） */
const AUTH = /^[A-Za-z0-9_-]{43}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** 置ける量：有料版 5 GB・無料版 200 MB */
export const PAID_QUOTA = 5_000_000_000;
export const FREE_QUOTA = 200_000_000;
/** 量を超えていても、小さいもの（変更の記録・目録・鍵など）はこの分まで置ける（同期が止まらないように） */
export const GRACE = 20_000_000;
export const SMALL = 256 * 1024;
/** 1 つの大きさ（Workers が受け取れる大きさの内側）と、置ける数 */
export const MAX_SIZE = 95_000_000;
export const MAX_FILES = 50_000;
/** ログインの印は、使われないまま 180 日たったら使えない */
export const SESSION_IDLE = 180 * 86_400_000;
/** 合言葉を 10 回続けて間違えたら、10 分ログインさせない */
export const LOCK_AFTER = 10;
export const LOCK_MS = 10 * 60_000;
/** ライト（App Store。docs/PLAN.md「ライト」）：Apple に聞き直す間・聞けなかったときに次に聞くまで・聞けないあいだ待つ長さ */
export const LITE_CHECK = 86_400_000;
export const LITE_RETRY = 10 * 60_000;
export const LITE_SLACK = 3 * 86_400_000;
/** 取引の番号を受け取る回数（1 時間に） */
export const LITE_TRIES = 30;

const te = new TextEncoder();
const b64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(text)));
const same = (a, b) => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

/** メールアドレスをそろえる（前後の空白・大文字小文字） */
export const normalizeEmail = (email) =>
  String(email ?? '')
    .trim()
    .toLowerCase();
export const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

/** アカウントの名前（メールアドレスから） */
export async function accountOf(email) {
  return hex((await sha256(`palettenote-account:${normalizeEmail(email)}`)).subarray(0, 16));
}

/**
 * App Store で申し込むときに付ける番号（appAccountToken。UUID）。アカウントごとに決まり、作り直しても同じ。
 * Apple に渡るので、アカウントの名前とは別のハッシュにする
 */
export async function liteTokenOf(acct) {
  const h = hex((await sha256(`palettenote-lite:${acct}`)).subarray(0, 16));
  return h.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/**
 * 有料版の証明（PN1-…。招待コード・サブスクリプションの証明）を確かめる関数を作る。
 * publicKeys：base64 の Ed25519 の公開鍵（32 バイト）。戻りの関数：(code) → {ok, until(ms)} か {ok: false}
 */
export function planVerifier(publicKeys) {
  let keys = null;
  return async (code) => {
    keys ??= await Promise.all(
      publicKeys.map((k) =>
        crypto.subtle.importKey(
          'raw',
          Uint8Array.from(atob(k), (c) => c.charCodeAt(0)),
          {name: 'Ed25519'},
          false,
          ['verify']
        )
      )
    );
    const text = normalizeCode(code);
    const bytes = text ? fromBase32(text) : null;
    if (!bytes || bytes.length !== PAYLOAD_BYTES + SIGNATURE_BYTES) return {ok: false};
    const payload = bytes.subarray(0, PAYLOAD_BYTES);
    const info = decodePayload(payload);
    if (!info) return {ok: false};
    for (const k of keys) {
      if (await crypto.subtle.verify({name: 'Ed25519'}, k, bytes.subarray(PAYLOAD_BYTES), payload))
        return {ok: true, id: info.id, until: expiresAt(info.expDays).getTime()};
    }
    return {ok: false};
  };
}
export {CODE_PREFIX};

/**
 * 1 つのアカウント。
 *   sql：Durable Object の ctx.storage.sql（exec(query, ...args) → {toArray()}）
 *   bucket：R2（get(key)・put(key, bytes)・delete(keys)・list({prefix, cursor})）
 *   acct：アカウントの名前（R2 の置き場は `${acct}/${name}`）
 *   verifyPlan(code) → {ok, id, until}
 *   appStore：Apple に聞く口（apple.js の createAppStore）。なければライトを売らない
 *   registry：会員の台帳への知らせ（registry.js。joined・seen・redeemed・deleted）。届かなくても同期は止めない
 */
const NO_REGISTRY = {joined() {}, seen() {}, redeemed: () => ({revoked: false}), deleted() {}};
export function createSyncAccount({
  sql,
  bucket,
  acct,
  verifyPlan,
  registry = NO_REGISTRY,
  appStore = null,
  now = () => Date.now(),
  random = null,
  log = (m) => console.log(m)
}) {
  const rand = random ?? ((n) => crypto.getRandomValues(new Uint8Array(n)));
  const rows = (q, ...a) => sql.exec(q, ...a).toArray();
  const run = (q, ...a) => void sql.exec(q, ...a).toArray();
  run('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)');
  run('CREATE TABLE IF NOT EXISTS session (h TEXT PRIMARY KEY, at INTEGER, seen INTEGER)');
  run('CREATE TABLE IF NOT EXISTS file (name TEXT PRIMARY KEY, size INTEGER, at INTEGER)');
  // 受け取った有料版の証明（番号ごと。止められたコードを外せるように）
  run('CREATE TABLE IF NOT EXISTS proof (id INTEGER PRIMARY KEY, until INTEGER)');
  const tell = async (what, ...a) => {
    try {
      return await registry[what](...a);
    } catch (e) {
      log(`registry ${what}: ${e?.message}`);
      return null;
    }
  };

  const getMeta = (k) => rows('SELECT v FROM meta WHERE k = ?', k)[0]?.v ?? null;
  const setMeta = (k, v) =>
    run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, String(v));
  const key = (name) => `${acct}/${name}`;
  const checkName = (name) => {
    if (!NAME.test(String(name ?? '')) || name === '.' || name === '..') throw new HttpError(400, '名前の形が違います');
  };
  const verifier = async (auth, salt) => hex(await sha256(`${salt}:${auth}`));

  async function issue() {
    const secret = b64url(rand(32));
    const t = now();
    run('INSERT INTO session (h, at, seen) VALUES (?, ?, ?)', hex(await sha256(secret)), t, t);
    // 古い印を片付ける
    run('DELETE FROM session WHERE seen < ?', t - SESSION_IDLE);
    return `${acct}.${secret}`;
  }

  // ---- ライト：{original, until, willRenew, ended, checked, tried}。ended：Apple が終わったと答えた ----
  const lite = () => JSON.parse(getMeta('lite') ?? 'null');
  /** いつまで使えるか。期限が来ても、更新されたかを Apple に聞けるまでは LITE_SLACK だけ待つ */
  const liteUntil = () => {
    const l = lite();
    if (!l || l.ended) return 0;
    return l.until > now() ? l.until : l.until + LITE_SLACK;
  };
  const saveLite = (r) =>
    setMeta(
      'lite',
      JSON.stringify({
        original: r.original,
        until: r.until,
        willRenew: r.willRenew,
        ended: !r.active,
        checked: now(),
        tried: now()
      })
    );
  /** 必要なら Apple に聞き直す（更新・解約・返金）。聞けなければ、いまのまま */
  async function refreshLite() {
    const l = lite();
    if (!l || !appStore) return;
    const t = now();
    const due = t - l.checked > LITE_CHECK || (!l.ended && t >= l.until);
    if (!due || t - l.tried < LITE_RETRY) return;
    setMeta('lite', JSON.stringify({...l, tried: t}));
    try {
      const r = await appStore.subscription(l.original);
      if (r) saveLite(r);
    } catch (e) {
      log(`lite: ${e?.message}`);
    }
  }

  const planUntil = () =>
    Math.max(
      liteUntil(),
      Number(getMeta('plan_until') ?? 0), // v0.36 のころに受け取った分（番号を持っていない）
      Number(rows('SELECT COALESCE(MAX(until), 0) AS u FROM proof')[0].u)
    );
  const plan = () => {
    const until = planUntil();
    const paid = until > now();
    return {paid, until: until ? new Date(until).toISOString() : null, quota: paid ? PAID_QUOTA : FREE_QUOTA};
  };
  const usage = () => {
    const r = rows('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS used FROM file')[0];
    return {count: Number(r.n), used: Number(r.used)};
  };

  return {
    exists: () => getMeta('verifier') !== null,

    /** ログイン（create：なければ作る）。戻り：{token, created}。email は会員の台帳へ */
    async login({auth, create = false, email = null}) {
      if (!AUTH.test(String(auth ?? ''))) throw new HttpError(400, '形が違います');
      const t = now();
      if (getMeta('verifier') === null) {
        if (!create) throw new HttpError(404, 'このメールアドレスのアカウントはありません', {unknown: true});
        const salt = b64url(rand(16));
        setMeta('salt', salt);
        setMeta('verifier', await verifier(auth, salt));
        setMeta('created', new Date(t).toISOString());
        await tell('joined', {acct, email, created: t});
        return {token: await issue(), created: true};
      }
      const lock = Number(getMeta('lock_until') ?? 0);
      if (lock > t)
        throw new HttpError(
          429,
          '合言葉を何度も間違えたので、しばらくログインできません。10 分ほどあとで試してください'
        );
      if (!same(await verifier(auth, getMeta('salt')), getMeta('verifier'))) {
        const fails = Number(getMeta('fails') ?? 0) + 1;
        if (fails >= LOCK_AFTER) {
          setMeta('fails', 0);
          setMeta('lock_until', t + LOCK_MS);
        } else setMeta('fails', fails);
        throw new HttpError(401, 'メールアドレスか合言葉が違います');
      }
      setMeta('fails', 0);
      await tell('joined', {acct, email, created: Date.parse(getMeta('created') ?? '') || t});
      return {token: await issue(), created: false};
    },

    /** ログインの印を確かめる（違えば 401）。1 日に 1 度だけ使った時刻を書く */
    async session(secret) {
      if (!SECRET.test(String(secret ?? ''))) throw new HttpError(401, 'ログインし直してください');
      const h = hex(await sha256(secret));
      const s = rows('SELECT seen FROM session WHERE h = ?', h)[0];
      const t = now();
      if (!s || Number(s.seen) < t - SESSION_IDLE) throw new HttpError(401, 'ログインし直してください');
      if (Number(s.seen) < t - 86_400_000) {
        run('UPDATE session SET seen = ? WHERE h = ?', t, h);
        await tell('seen', {acct, ...usage(), planUntil: planUntil()});
      }
      return h;
    },
    async logout(secret) {
      run('DELETE FROM session WHERE h = ?', hex(await sha256(secret)));
    },
    /** 合言葉を変えた：ログインの鍵を替え、ほかのログインを外す */
    async setAuth(h, auth) {
      if (!AUTH.test(String(auth ?? ''))) throw new HttpError(400, '形が違います');
      const salt = b64url(rand(16));
      setMeta('salt', salt);
      setMeta('verifier', await verifier(auth, salt));
      run('DELETE FROM session WHERE h != ?', h);
    },

    refreshLite,
    /**
     * ライト：App Store の取引の番号を受け取り、Apple に確かめて量を増やす。
     * 申し込んだときの番号（liteToken）がこのアカウントのものだけ受ける（番号を当てて、ほかの人の購入を使えないように）
     */
    async linkLite(transaction) {
      if (!appStore) throw new HttpError(503, 'いまは申し込みを確かめられません');
      const id = String(transaction ?? '');
      if (!/^\d{1,30}$/.test(id)) throw new HttpError(400, '取引の番号の形が違います');
      const hour = Math.floor(now() / 3600_000);
      const [h, n] = (getMeta('lite_tries') ?? '0:0').split(':').map(Number);
      const tries = h === hour ? n + 1 : 1;
      if (tries > LITE_TRIES) throw new HttpError(429, '時間をおいて、もう一度試してください');
      setMeta('lite_tries', `${hour}:${tries}`);
      let r;
      try {
        r = await appStore.subscription(id);
      } catch (e) {
        log(`lite: ${e?.message}`);
        throw new HttpError(502, 'App Store に確かめられませんでした。時間をおいて、もう一度試してください');
      }
      if (!r) throw new HttpError(404, 'App Store に購入が見つかりませんでした');
      if (lite()?.original !== r.original && !r.tokens.includes(await liteTokenOf(acct)))
        throw new HttpError(
          409,
          'この購入は、別の同期のアカウントで申し込んだものです。申し込んだアカウントでログインしてください',
          {other: true}
        );
      // 前の申し込みが生きているのに、終わった古い取引で上書きしない
      if (r.active || lite()?.original === r.original || !liteUntil()) saveLite(r);
      await tell('seen', {acct, ...usage(), planUntil: planUntil()});
    },

    /** grant：管理者がこのアカウントに付けた招待コード（アプリが受け取って入れる） */
    me: () => {
      const grant = getMeta('grant');
      const l = lite();
      return {
        ...plan(),
        ...usage(),
        ...(grant ? {grant} : {}),
        ...(liteUntil() > now() ? {lite: {until: new Date(l.until).toISOString(), willRenew: l.willRenew}} : {})
      };
    },
    /** ライトを申し込むときに付ける番号。サーバーの用意ができていなければ null（申し込ませない） */
    liteToken: async () => (appStore ? await liteTokenOf(acct) : null),

    /** 有料版の証明を受け取る（期限の遅いほうが効く）。止められたコードは 403 */
    async linkPlan(code) {
      const v = await verifyPlan(String(code ?? ''));
      if (!v.ok) throw new HttpError(400, 'このコードは使えません');
      const r = await tell('redeemed', {acct, id: v.id, until: v.until});
      if (r?.revoked) throw new HttpError(403, 'このコードは止められています', {revoked: true});
      run(
        'INSERT INTO proof (id, until) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET until = MAX(until, excluded.until)',
        v.id,
        v.until
      );
      await tell('seen', {acct, ...usage(), planUntil: planUntil()});
      return plan();
    },

    // ---- 管理者ページから（worker.js の RPC。外からは呼べない） ----
    /** 様子：作った日・ログインの数・ロック・量・有料版 */
    info() {
      const t = now();
      return {
        exists: getMeta('verifier') !== null,
        created: getMeta('created'),
        sessions: Number(rows('SELECT COUNT(*) AS n FROM session WHERE seen >= ?', t - SESSION_IDLE)[0].n),
        lastSeen: (() => {
          const s = Number(rows('SELECT COALESCE(MAX(seen), 0) AS s FROM session')[0].s);
          return s ? new Date(s).toISOString() : null;
        })(),
        lockedUntil:
          Number(getMeta('lock_until') ?? 0) > t ? new Date(Number(getMeta('lock_until'))).toISOString() : null,
        fails: Number(getMeta('fails') ?? 0),
        grant: getMeta('grant'),
        lite: lite(),
        proofs: rows('SELECT id, until FROM proof ORDER BY until DESC').map((r) => ({
          id: Number(r.id),
          until: new Date(Number(r.until)).toISOString()
        })),
        ...plan(),
        ...usage()
      };
    },
    /** すべての端末のログインを外す */
    logoutAll() {
      run('DELETE FROM session');
    },
    /** 合言葉の間違いのロックを外す */
    unlock() {
      setMeta('fails', 0);
      setMeta('lock_until', 0);
    },
    /** 招待コードを付ける（アプリが次に同期したときに受け取る。サーバーの量はすぐ 5 GB） */
    async grant(code, {id, until}) {
      setMeta('grant', code);
      run(
        'INSERT INTO proof (id, until) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET until = excluded.until',
        id,
        until
      );
      await tell('seen', {acct, ...usage(), planUntil: planUntil()});
      return plan();
    },
    /** 止めたコードを外す */
    async revoke(id) {
      const p = rows('SELECT until FROM proof WHERE id = ?', id)[0];
      run('DELETE FROM proof WHERE id = ?', id);
      // 番号を持たない古い期限が、このコードのものなら外す
      if (p && Number(getMeta('plan_until') ?? 0) === Number(p.until)) setMeta('plan_until', 0);
      const g = getMeta('grant');
      if (g) {
        const v = await verifyPlan(g);
        if (v.ok && v.id === id) run('DELETE FROM meta WHERE k = ?', 'grant');
      }
      await tell('seen', {acct, ...usage(), planUntil: planUntil()});
      return plan();
    },

    list: () =>
      rows('SELECT name, size FROM file ORDER BY name').map((r) => ({id: r.name, name: r.name, size: Number(r.size)})),

    async get(name) {
      checkName(name);
      const obj = await bucket.get(key(name));
      if (!obj) throw new HttpError(404, 'ありません');
      return obj;
    },

    async put(name, bytes) {
      checkName(name);
      const size = bytes.byteLength;
      if (size > MAX_SIZE) throw new HttpError(413, '1 つのファイルが大きすぎます（95 MB まで）', {quota: true});
      await refreshLite();
      const old = rows('SELECT size FROM file WHERE name = ?', name)[0];
      const {count, used} = usage();
      if (!old && count >= MAX_FILES) throw new HttpError(413, '置ける数を超えました', {quota: true});
      const after = used - Number(old?.size ?? 0) + size;
      const {quota, paid} = plan();
      const small = size <= SMALL && !name.startsWith('f-');
      if (after > quota + (small ? GRACE : 0) && after > used)
        throw new HttpError(
          413,
          paid
            ? '置ける量（5 GB）を超えました。使っていない資料を消してください'
            : '無料で置ける量（200 MB）を超えました。使っていない資料を消すか、設定の「プラン」で増やしてください',
          {quota: true}
        );
      await bucket.put(key(name), bytes);
      run(
        'INSERT INTO file (name, size, at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET size = excluded.size, at = excluded.at',
        name,
        size,
        now()
      );
      return {id: name};
    },

    async remove(name) {
      checkName(name);
      await bucket.delete(key(name));
      run('DELETE FROM file WHERE name = ?', name);
    },

    /** アカウントを消す：置いたものをすべて消す（Durable Object の中は呼んだ側が消す） */
    async destroy() {
      for (;;) {
        const names = rows('SELECT name FROM file LIMIT 500').map((r) => r.name);
        if (!names.length) break;
        await bucket.delete(names.map(key));
        for (const n of names) run('DELETE FROM file WHERE name = ?', n);
      }
      // 名前の表に載っていないもの（途中で切れた置き方）も消す
      let cursor;
      do {
        const l = await bucket.list({prefix: `${acct}/`, cursor});
        if (l.objects.length) await bucket.delete(l.objects.map((o) => o.key));
        cursor = l.truncated ? l.cursor : undefined;
      } while (cursor);
      run('DELETE FROM session');
      run('DELETE FROM meta');
      run('DELETE FROM proof');
      await tell('deleted', acct);
    }
  };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400'
};
/** すぐ知らせる口（WebSocket。docs/SYNC.md §19） */
export const LIVE_PATH = '/sync/live';
export const LIVE_PROTOCOL = 'palettenote';
/** 行ごとの変更のかたまりの名前（src/shared/relay.js の changeName）なら、送った端末 */
export const changeDevice = (name) => /^c-([0-9a-zA-Z-]+)-\d{15}-\d{10}$/.exec(name)?.[1] ?? null;
export const json = (body, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS}
  });
export const preflight = () => new Response(null, {status: 204, headers: CORS});
export const errorResponse = (e) => {
  const status = e instanceof HttpError ? e.status : 500;
  if (status === 500) console.log(`sync error: ${e?.message}`);
  return json({error: e instanceof HttpError ? e.message : '失敗しました', ...(e?.extra ?? {})}, status);
};

/** 入口（worker.js）で：どのアカウントへ回すか。ログインはメールアドレスから、ほかは印の頭から */
export async function routeOf(request) {
  const url = new URL(request.url);
  if (request.method === 'POST' && url.pathname === '/sync/login') {
    const body = await request.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    if (!EMAIL.test(email)) throw new HttpError(400, 'メールアドレスの形が違います');
    return {acct: await accountOf(email), body: {auth: body.auth, create: body.create === true, email}};
  }
  // すぐ知らせる口（/sync/live）は WebSocket：ブラウザは見出しを付けられないので、印を副プロトコル（t.<印>）で受ける
  const live =
    url.pathname === LIVE_PATH
      ? (request.headers.get('Sec-WebSocket-Protocol') ?? '')
          .split(',')
          .map((x) => x.trim())
          .find((x) => x.startsWith('t.'))
          ?.slice(2)
      : null;
  const header = live ? `Bearer ${live}` : (request.headers.get('Authorization') ?? '');
  const m = header.match(/^Bearer ([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/);
  if (!m) throw new HttpError(401, 'ログインし直してください');
  return {acct: m[1], secret: m[2]};
}

/**
 * Durable Object の中で：1 つのアカウントへの頼みを受ける。
 * route：routeOf の戻り（ログインの body・印）。onDestroy：消したあとに Durable Object の中を消す
 */
export async function handleAccount(
  request,
  account,
  route,
  {onDestroy = async () => {}, onLive = null, onChanged = () => {}} = {}
) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  try {
    if (method === 'POST' && path === '/sync/login') return json(await account.login(route.body));
    const h = await account.session(route.secret);
    const me = async () => {
      const liteToken = await account.liteToken();
      return json({...account.me(), ...(liteToken ? {liteToken} : {})});
    };
    if (method === 'GET' && path === '/sync/me') {
      await account.refreshLite();
      return await me();
    }
    if (path === LIVE_PATH) {
      if (!onLive || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
        throw new HttpError(426, 'WebSocket で開いてください');
      return onLive(String(url.searchParams.get('d') ?? '').slice(0, 64));
    }
    if (method === 'POST' && path === '/sync/logout') {
      await account.logout(route.secret);
      return json({ok: true});
    }
    if (method === 'POST' && path === '/sync/auth') {
      const body = await request.json().catch(() => ({}));
      await account.setAuth(h, body.auth);
      return json({ok: true});
    }
    if (method === 'POST' && path === '/sync/plan') {
      const body = await request.json().catch(() => ({}));
      return json(await account.linkPlan(body.code));
    }
    if (method === 'POST' && path === '/sync/lite') {
      const body = await request.json().catch(() => ({}));
      await account.linkLite(body.transaction);
      return await me();
    }
    if (method === 'POST' && path === '/sync/delete') {
      await account.destroy();
      await onDestroy();
      return json({ok: true});
    }
    if (method === 'GET' && path === '/sync/files') return json({files: account.list()});
    const m = path.match(/^\/sync\/files\/([^/]+)$/);
    if (m) {
      const name = decodeURIComponent(m[1]);
      if (method === 'GET') {
        const obj = await account.get(name);
        return new Response(obj.body, {
          headers: {'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', ...CORS}
        });
      }
      if (method === 'PUT') {
        const r = await account.put(name, new Uint8Array(await request.arrayBuffer()));
        // 行ごとの変更のかたまり（c-<端末>-…）が届いた：ほかの端末にすぐ知らせる（送った端末には知らせない）
        const dev = changeDevice(name);
        if (dev) onChanged(dev);
        return json(r);
      }
      if (method === 'DELETE') {
        await account.remove(name);
        return json({ok: true});
      }
    }
    return json({error: 'not found'}, 404);
  } catch (e) {
    return errorResponse(e);
  }
}
