// 無料版と有料版（v0.34.0・サブスクリプションは v0.35.0。docs/PLAN.md）。パソコンのアプリだけ（main.js が ctx.plan を作る。
// iPad のアプリは作らない）。有料版の証明は 2 つ：
//   ・招待コード（plan.code）：開発者が自分の Mac にある秘密鍵で署名したもの（scripts/plan-code.mjs）か、
//     管理者ページ（v0.37.0。docs/ADMIN.md）でサーバーの鍵で署名したもの。管理者は止められる（1 日に 1 度確かめる）
//   ・サブスクリプション（plan.sub）：支払いのあと、サーバー（server/plan-worker）が期間の終わりまでの証明に署名して渡す
// アプリは公開鍵で署名を確かめるだけ。秘密鍵はリポジトリに入れない。買う場所（PLAN_BUY_URL）がまだなければ、無料版の制限はかけない
import crypto from 'node:crypto';
import {
  CODE_PREFIX,
  LIMIT_MESSAGE,
  PAYLOAD_BYTES,
  SIGNATURE_BYTES,
  decodePayload,
  expiresAt,
  fromBase32,
  normalizeCode,
  planUsage,
  roomFor,
  toBase32,
  FREE_LIMITS
} from '../shared/plan.js';

/** 招待コードの公開鍵・サーバーが出す証明の公開鍵（src/shared/plan.js。同期のサーバーも同じものを使う） */
export {PLAN_PUBLIC_KEY, PLAN_SERVER_PUBLIC_KEY} from '../shared/plan.js';
import {PLAN_PUBLIC_KEY, PLAN_SERVER_PUBLIC_KEY} from '../shared/plan.js';

/** サーバーの場所 */
export const PLAN_SERVER_URL = 'https://api.daigakunote.com';

/** 有料版を買う場所（Stripe の Payment Link。月 300 円のサブスクリプション）。null のあいだは制限をかけない */
export const PLAN_BUY_URL = 'https://buy.stripe.com/8x200j2rk3XF3fo3QW5sA00';

/** 証明の期限のこの日数前から、サーバーに更新を頼む */
const RENEW_DAYS = 7;
/** 支払いの画面を開いてから、この日数のあいだは「支払いの完了」を待つ */
const PENDING_DAYS = 7;
/** 招待コードが止められていないか、この間をあけて確かめる */
const REVOKE_CHECK_MS = 86_400_000;
const DAY = 86400000;

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/** base64 の 32 バイトから公開鍵を作る。形が違えば null */
export function publicKeyFrom(base64) {
  if (!base64) return null;
  const raw = Buffer.from(base64, 'base64');
  if (raw.length !== 32) return null;
  return crypto.createPublicKey({key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki'});
}

/**
 * コードを読んで署名を確かめる。戻り：{ok: true, id, expiresAt: Date, expired} か {ok: false, message}
 * （期限切れでも署名が正しければ ok: true・expired: true。画面で「期限が切れています」と出すため）
 */
export function verifyCode(text, {publicKey, publicKeys = [publicKey], now = new Date()}) {
  const bytes = fromBase32(normalizeCode(text));
  if (!bytes || bytes.length !== PAYLOAD_BYTES + SIGNATURE_BYTES)
    return {ok: false, message: 'コードの形が違います。もう一度確かめてください'};
  const payload = bytes.subarray(0, PAYLOAD_BYTES);
  const sig = bytes.subarray(PAYLOAD_BYTES);
  const info = decodePayload(payload);
  let good = false;
  try {
    good = !!info && publicKeys.some((k) => !!k && crypto.verify(null, payload, k, sig));
  } catch {
    good = false;
  }
  if (!good) return {ok: false, message: 'このコードは使えません。もう一度確かめてください'};
  const until = expiresAt(info.expDays);
  return {ok: true, id: info.id, expiresAt: until, expired: now.getTime() >= until.getTime()};
}

/** 画面に出すコード（後ろの 4 字だけ見せる） */
const maskCode = (code) => `${CODE_PREFIX}…${code.slice(-4)}`;

/**
 * プランの状態と制限。repo：設定（plan.code・plan.sub・plan.pending）と資料の数
 *   status()        → {enforced, paid, via, expiresAt, expired, code, sub, pending, usage, limits, buyUrl}
 *   redeem(text)    → 招待コードを入れる（正しく期限内なら保存して status を返す。違えば例外）
 *   remove()        → 招待コードを外す
 *   adopt(code)     → 管理者が同期のアカウントに付けたコードを受け取る（今より期限が遅ければ入れる。入れたら true）
 *   buy()           → 支払いの画面の URL を作る（アプリの番号を付ける。支払いが済むと refresh() で有料版になる）
 *   refresh()       → サーバーに聞く：支払いが済んだか・期限が近い証明の更新。つながらなければ何もしない
 *   portal()        → サブスクリプションの管理画面（Stripe）の URL
 *   check(what)     → 'materials'・'notes' を 1 つ足せるか。足せなければ例外（LIMIT_MESSAGE）
 *   room(what)      → あといくつ足せるか（有料版・制限なしは Infinity）
 *   lmsAllowed()    → 大学の LMS からの自動の取り込みを使えるか
 */
export function createPlan({
  repo,
  publicKey = PLAN_PUBLIC_KEY,
  serverKey = PLAN_SERVER_PUBLIC_KEY,
  serverUrl = PLAN_SERVER_URL,
  buyUrl = PLAN_BUY_URL,
  fetch: fetchFn = globalThis.fetch,
  now = () => new Date()
}) {
  const inviteKey = publicKeyFrom(publicKey);
  const subKey = publicKeyFrom(serverKey);
  const enforced = !!buyUrl && !!inviteKey && !!subKey;
  const verify = (code, key) => {
    if (!code || !key) return null;
    const v = verifyCode(code, {publicKeys: [key], now: now()});
    return v.ok ? v : null;
  };
  const read = () => {
    const code = repo.getSetting('plan.code', null);
    const sub = repo.getSetting('plan.sub', null);
    return {
      code,
      // 招待コード：開発者の Mac の鍵か、管理者ページ（サーバーの鍵）で署名したもの
      invite: verify(code, inviteKey) ?? verify(code, subKey),
      sub: sub && typeof sub === 'object' ? sub : null,
      subPass: sub && typeof sub === 'object' ? verify(sub.token, subKey) : null
    };
  };
  const pending = () => {
    const p = repo.getSetting('plan.pending', null);
    if (!p?.ref || !(now().getTime() - Date.parse(p.at) < PENDING_DAYS * DAY)) return null;
    return p;
  };
  const status = () => {
    const {code, invite, sub, subPass} = read();
    const live = [subPass, invite].filter((v) => v && !v.expired);
    const best = live.sort((a, b) => b.expiresAt - a.expiresAt)[0] ?? subPass ?? invite ?? null;
    const paid = !enforced || live.length > 0;
    return {
      enforced,
      paid,
      via: live.includes(subPass) ? 'sub' : live.includes(invite) ? 'code' : null,
      // 証明を持っている（制限をかける前でも：同期のサーバーに置ける量が 5 GB になる。docs/SYNC.md §18）
      proven: live.length > 0,
      code: code ? maskCode(code) : null,
      expiresAt: best?.expiresAt?.toISOString() ?? null,
      expired: !!best?.expired && live.length === 0,
      sub: sub ? {status: sub.status ?? null, cancelAtPeriodEnd: !!sub.cancelAtPeriodEnd} : null,
      pending: !!pending() && !sub,
      usage: planUsage(repo.db),
      limits: {...FREE_LIMITS},
      buyUrl: enforced ? buyUrl : null,
      // 管理者が止めた招待コード（外したもの。画面で知らせる）
      revoked: repo.getSetting('plan.revoked', null)?.code ?? null
    };
  };
  const room = (what) => {
    const s = status();
    return roomFor(s, s.usage, what);
  };
  const post = async (path, body) => {
    const res = await fetchFn(`${serverUrl}${path}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });
    const data = await res.json().catch(() => ({}));
    return {status: res.status, ok: res.ok, data};
  };
  const saveSub = (sub, key, d) => {
    if (!verify(d?.token, subKey)) return false;
    repo.setSetting('plan.sub', {
      sub,
      key,
      token: d.token,
      status: d.status ?? null,
      cancelAtPeriodEnd: !!d.cancelAtPeriodEnd
    });
    return true;
  };
  /** 招待コードが止められていないか（1 日に 1 度）。止められていれば外す */
  const checkRevoked = async () => {
    const {code, invite} = read();
    if (!code || !invite || invite.expired) return;
    const last = repo.getSetting('plan.codeChecked', null);
    if (last?.code === code && now().getTime() - Date.parse(last.at) < REVOKE_CHECK_MS) return;
    const r = await post('/code/status', {code});
    if (!r.ok) return;
    repo.setSetting('plan.codeChecked', {code, at: now().toISOString()});
    if (r.data?.revoked === true) {
      repo.setSetting('plan.code', null);
      repo.setSetting('plan.revoked', {code: maskCode(code), at: now().toISOString()});
    }
  };
  let busy = null;
  const refreshOnce = async () => {
    if (!fetchFn) return status();
    try {
      await checkRevoked();
    } catch {
      // つながらない：次の機会にまた確かめる
    }
    if (!enforced) return status();
    const {sub, subPass} = read();
    try {
      if (!sub) {
        const p = pending();
        if (p) {
          const r = await post('/claim', {ref: p.ref});
          if (r.ok && r.data?.token && saveSub(r.data.sub, p.ref, r.data)) repo.setSetting('plan.pending', null);
        } else if (repo.getSetting('plan.pending', null)) repo.setSetting('plan.pending', null);
      } else if (!subPass || subPass.expiresAt.getTime() - now().getTime() < RENEW_DAYS * DAY) {
        const r = await post('/renew', {sub: sub.sub, key: sub.key});
        if (r.ok) saveSub(sub.sub, sub.key, r.data);
        // 解約して期間が終わった・別のサブスクリプションになった：持っている証明の期限までは有料版のまま
        else if ((r.status === 410 || r.status === 403) && (!subPass || subPass.expired))
          repo.setSetting('plan.sub', null);
      }
    } catch {
      // つながらない：次の機会にまた聞く（持っている証明の期限までは有料版のまま）
    }
    return status();
  };
  return {
    status,
    room,
    redeem(text) {
      // 制限をかける前でも、招待コードは入れられる（同期のサーバーに置ける量が 5 GB になる）
      if (!inviteKey) throw new Error('この版では招待コードはまだ使えません');
      const v = verifyCode(text, {publicKeys: [inviteKey, subKey], now: now()});
      if (!v.ok) throw new Error(v.message);
      if (v.expired) throw new Error('このコードは期限が切れています');
      repo.setSetting('plan.code', toBase32(fromBase32(normalizeCode(text))));
      repo.setSetting('plan.revoked', null);
      return status();
    },
    remove() {
      repo.setSetting('plan.code', null);
      repo.setSetting('plan.revoked', null);
      return status();
    },
    adopt(text) {
      const v = text ? verifyCode(text, {publicKeys: [subKey], now: now()}) : null;
      if (!v?.ok || v.expired) return false;
      const code = toBase32(fromBase32(normalizeCode(text)));
      const {code: cur, invite} = read();
      if (cur === code) return false;
      if (invite && !invite.expired && invite.expiresAt.getTime() >= v.expiresAt.getTime()) return false;
      repo.setSetting('plan.code', code);
      repo.setSetting('plan.revoked', null);
      return true;
    },
    buy() {
      if (!enforced) throw new Error('この版ではまだ有料版を買えません');
      const ref = crypto.randomBytes(24).toString('base64url');
      repo.setSetting('plan.pending', {ref, at: now().toISOString()});
      const url = new URL(buyUrl);
      url.searchParams.set('client_reference_id', ref);
      return {url: url.toString()};
    },
    refresh() {
      busy ??= refreshOnce().finally(() => (busy = null));
      return busy;
    },
    async portal() {
      const {sub} = read();
      if (!sub) throw new Error('サブスクリプションがありません');
      const r = await post('/portal', {sub: sub.sub, key: sub.key}).catch(() => null);
      if (!r?.ok || !/^https:\/\//.test(r.data?.url ?? ''))
        throw new Error('管理画面を開けませんでした。時間をおいてもう一度試してください');
      return {url: r.data.url};
    },
    check(what) {
      if (room(what) < 1) throw Object.assign(new Error(LIMIT_MESSAGE[what]), {code: 'plan-limit'});
    },
    lmsAllowed() {
      return status().paid;
    }
  };
}
