// 同期のサーバー（docs/SYNC.md §18。server/plan-worker の /sync/…）とやりとりする。パソコンと iPad で同じものを使う。
// - ログインの鍵：合言葉とメールアドレスから scrypt で作る（合言葉そのものはサーバーへ送らない）。
//   暗号化の鍵を包む鍵（keyring.js。乱数の塩）とは塩が違うので、ログインの鍵から包む鍵は分からない
// - 置き場：ドライブと同じ形（list・get・put・putText・remove。id は名前）。sync.js・relay.js・adopt.js はそのまま使える
import {scryptAsync} from '@noble/hashes/scrypt.js';
import {SCRYPT, normalizePassphrase} from './keyring.js';

export const SYNC_SERVER_URL = 'https://api.daigakunote.com';

const te = new TextEncoder();
const b64url = (bytes) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** メールアドレスをそろえる（前後の空白・大文字小文字） */
export const normalizeEmail = (email) =>
  String(email ?? '')
    .trim()
    .toLowerCase();
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
/** メールアドレスの形が違えば、その言葉。よければ null */
export const emailProblem = (email) => (EMAIL.test(normalizeEmail(email)) ? null : 'メールアドレスの形が違います');

/** ログインの鍵（32 バイトを base64url）。scrypt で、iPad（第 8 世代）で 1〜2 秒 */
export async function authKey(email, passphrase, {onProgress} = {}) {
  const key = await scryptAsync(
    te.encode(normalizePassphrase(passphrase)),
    te.encode(`palettenote-auth:v1:${normalizeEmail(email)}`),
    {...SCRYPT, dkLen: 32, onProgress}
  );
  return b64url(key);
}

/** サーバーの言葉（なければ status から）で Error を作る。e.status・e.quota・e.unknown を付ける */
function failure(r, what) {
  const msg =
    r.json?.error ??
    (r.status === 401
      ? 'ログインし直してください'
      : r.status === 413
        ? '置ける量を超えました'
        : `同期のサーバーで失敗しました（${what}・${r.status}）`);
  const e = new Error(msg);
  e.status = r.status;
  if (r.json?.quota) e.quota = true;
  if (r.json?.unknown) e.unknown = true;
  return e;
}

/** fetch を http（{get, send}）の形にする（パソコン。iPad は ipad/src/cloud/native.js の http） */
export function fetchHttp(fetch = globalThis.fetch) {
  return {
    async get(url, headers = {}, binary = false) {
      const r = await fetch(url, {headers});
      return binary && r.ok
        ? {status: r.status, json: null, bytes: new Uint8Array(await r.arrayBuffer())}
        : {status: r.status, json: await r.json().catch(() => null), bytes: null};
    },
    async send(method, url, headers, body) {
      const r = await fetch(url, {method, headers, body});
      return {status: r.status, json: await r.json().catch(() => null)};
    }
  };
}

/**
 * サーバーとのやりとり。http：{get, send}。getToken()：ログインの印（なければ null）
 * 429・5xx・つながらないときは、少し待って 3 回まで送り直す
 */
export function createSyncServer({
  http,
  getToken = async () => null,
  base = SYNC_SERVER_URL,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
}) {
  const call = async (what, fn) => {
    for (let i = 0; ; i++) {
      let r;
      try {
        r = await fn();
      } catch (e) {
        if (e.status) throw e; // ログインしていない（送る前に分かった）：送り直さない
        if (i < 3) {
          await sleep(500 * 2 ** i);
          continue;
        }
        throw new Error(`同期のサーバーにつながりませんでした（${e.message}）`);
      }
      if ((r.status >= 500 || (r.status === 429 && what !== 'login')) && i < 3) {
        await sleep(500 * 2 ** i);
        continue;
      }
      if (r.status < 200 || r.status >= 300) throw failure(r, what);
      return r;
    }
  };
  const auth = async () => {
    const t = await getToken();
    if (!t) throw Object.assign(new Error('ログインしていません'), {status: 401});
    return {Authorization: `Bearer ${t}`};
  };
  const postJson = async (what, path, body, withAuth = true) => {
    const headers = {'Content-Type': 'application/json', ...(withAuth ? await auth() : {})};
    return (await call(what, () => http.send('POST', `${base}${path}`, headers, JSON.stringify(body ?? {})))).json;
  };
  const file = (name) => `${base}/sync/files/${encodeURIComponent(name)}`;

  const api = {
    /** ログイン（create：なければ作る）。戻り：{token, created}。アカウントがなければ e.unknown の Error */
    login: (email, auth, {create = false} = {}) =>
      postJson('login', '/sync/login', {email: normalizeEmail(email), auth, create}, false),
    logout: () => postJson('logout', '/sync/logout'),
    /** 合言葉を変えた：ログインの鍵を替える（ほかの端末のログインは外れる） */
    setAuth: (auth) => postJson('auth', '/sync/auth', {auth}),
    /** 有料版の証明（PN1-…）を渡す。戻り：{paid, until, quota} */
    linkPlan: (code) => postJson('plan', '/sync/plan', {code}),
    /** ライト：App Store の取引の番号を渡す（サーバーが Apple に確かめる）。戻り：me と同じ */
    linkLite: (transaction) => postJson('lite', '/sync/lite', {transaction}),
    /** アカウントを消す（置いたものもすべて消える） */
    deleteAccount: () => postJson('delete', '/sync/delete'),
    /** 使っている量：{paid, until, quota, count, used, lite: {until, willRenew}, liteToken}（lite：ライトのとき。liteToken：申し込むときに付ける番号） */
    me: async () => (await call('me', async () => http.get(`${base}/sync/me`, await auth()))).json,

    // ---- 置き場（ドライブと同じ形。id は名前）----
    async list() {
      return (await call('list', async () => http.get(`${base}/sync/files`, await auth()))).json.files;
    },
    async get(id) {
      return (await call('get', async () => http.get(file(id), await auth(), true))).bytes;
    },
    async put(name, bytes, _id = null) {
      const headers = {'Content-Type': 'application/octet-stream', ...(await auth())};
      return (await call('put', () => http.send('PUT', file(name), headers, bytes))).json;
    },
    putText: (name, text, id = null) => api.put(name, te.encode(text), id),
    async remove(id) {
      await call('remove', async () => http.send('DELETE', file(id), await auth(), undefined));
      return null;
    }
  };
  return api;
}

/** すぐ知らせる口へ送る ping の間隔（つながりが黙って切れていないか確かめる。サーバーは起きずに pong を返す） */
export const LIVE_PING_MS = 30_000;

/**
 * すぐ知らせる口（docs/SYNC.md §19。WebSocket）につなぐ：ほかの端末が行ごとの変更を送ると、onChange() が呼ばれる。
 * つながったとき（つなぎ直したときも）にも 1 度呼ぶ（切れていたあいだの分を受ける）。切れたら、少しずつ間をあけてつなぎ直す。
 * getToken()：ログインの印（なければつながない）。device：この端末の番号（自分が送った知らせは来ない）。戻り：{close()}
 */
export function connectLive({
  getToken,
  device,
  onChange,
  WebSocket = globalThis.WebSocket,
  base = SYNC_SERVER_URL,
  log = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  let ws = null;
  let closed = false;
  let retry = null;
  let ping = null;
  let wait = 1000;
  const url = `${base.replace(/^http/, 'ws')}/sync/live?d=${encodeURIComponent(device ?? '')}`;
  const later = () => {
    if (closed) return;
    clearTimer(retry);
    retry = setTimer(open, wait);
    wait = Math.min(wait * 2, 5 * 60_000);
  };
  async function open() {
    if (closed || !WebSocket) return;
    const token = await Promise.resolve(getToken()).catch(() => null);
    if (closed) return;
    if (!token) {
      retry = setTimer(open, 15_000); // ログインするまで待つ（すぐ始められるように、間は広げない）
      return;
    }
    let sock;
    try {
      sock = new WebSocket(url, ['palettenote', `t.${token}`]);
    } catch (e) {
      log(`live: つなげませんでした：${e.message}`);
      return later();
    }
    ws = sock;
    sock.onopen = () => {
      wait = 1000;
      const beat = () => {
        try {
          sock.send('ping');
        } catch {
          // 閉じかけ
        }
        ping = setTimer(beat, LIVE_PING_MS);
      };
      ping = setTimer(beat, LIVE_PING_MS);
      onChange();
    };
    sock.onmessage = (e) => {
      if (typeof e.data === 'string' && e.data.includes('"changed"')) onChange();
    };
    sock.onclose = () => {
      clearTimer(ping);
      if (ws === sock) ws = null;
      later();
    };
    sock.onerror = () => {
      // onclose が続いて呼ばれる
    };
  }
  open();
  return {
    close() {
      closed = true;
      clearTimer(retry);
      clearTimer(ping);
      try {
        ws?.close();
      } catch {
        // もう閉じている
      }
      ws = null;
    },
    get open() {
      return !!ws && ws.readyState === 1;
    }
  };
}
