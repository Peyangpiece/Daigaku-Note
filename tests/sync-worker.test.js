// 同期のサーバー（server/plan-worker/src/sync.js。docs/SYNC.md §18）：アカウント・ログイン・置く・量・有料版・消す
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {
  FREE_QUOTA,
  GRACE,
  LOCK_AFTER,
  PAID_QUOTA,
  accountOf,
  changeDevice,
  createSyncAccount,
  handleAccount,
  planVerifier,
  routeOf
} from '../server/plan-worker/src/sync.js';
import {CODE_PREFIX, encodePayload, toBase32} from '../src/shared/plan.js';

const memSql = () => {
  const db = new DatabaseSync(':memory:');
  return {exec: (q, ...a) => ({toArray: () => db.prepare(q).all(...a)})};
};
const memBucket = () => {
  const m = new Map();
  return {
    m,
    get: async (k) => (m.has(k) ? {body: m.get(k)} : null),
    put: async (k, v) => void m.set(k, v),
    delete: async (keys) => {
      for (const k of [keys].flat()) m.delete(k);
    },
    list: async ({prefix}) => ({
      objects: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({key})),
      truncated: false
    })
  };
};
const AUTH = 'A'.repeat(43);
const AUTH2 = 'B'.repeat(43);
const ACCT = '0123456789abcdef0123456789abcdef';

function account({
  verifyPlan = async () => ({ok: false}),
  now = () => Date.parse('2026-12-10T00:00:00Z'),
  bucket = memBucket()
} = {}) {
  return {a: createSyncAccount({sql: memSql(), bucket, acct: ACCT, verifyPlan, now}), bucket};
}
const secretOf = (token) => token.split('.')[1];

test('accountOf：メールアドレスの大文字・空白をそろえ、32 文字の 16 進にする（メールアドレスそのものは持たない）', async () => {
  const a = await accountOf(' Taro@Example.com ');
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(a, await accountOf('taro@example.com'));
  assert.notEqual(a, await accountOf('jiro@example.com'));
});

test('ログイン：ないアカウントは 404（create で作る）。合言葉が違えば 401。10 回で 10 分止める', async () => {
  let t = Date.parse('2026-12-10T00:00:00Z');
  const {a} = account({now: () => t});
  await assert.rejects(a.login({auth: AUTH}), (e) => e.status === 404 && e.extra.unknown === true);
  await assert.rejects(a.login({auth: 'short', create: true}), (e) => e.status === 400);
  const r = await a.login({auth: AUTH, create: true});
  assert.equal(r.created, true);
  assert.match(r.token, new RegExp(`^${ACCT}\\.[A-Za-z0-9_-]{43}$`));
  // もうあるときは create でも作り直さない（合言葉を確かめる）
  await assert.rejects(a.login({auth: AUTH2, create: true}), (e) => e.status === 401);
  const r2 = await a.login({auth: AUTH});
  assert.equal(r2.created, false);
  for (let i = 0; i < LOCK_AFTER; i++) await assert.rejects(a.login({auth: AUTH2}), (e) => e.status === 401);
  await assert.rejects(a.login({auth: AUTH}), (e) => e.status === 429); // 正しくても止める
  t += 11 * 60_000;
  assert.equal((await a.login({auth: AUTH})).created, false);
});

test('ログインの印：確かめる・外す・合言葉を変えるとほかの印は使えない・180 日使わなければ使えない', async () => {
  let t = Date.parse('2026-12-10T00:00:00Z');
  const {a} = account({now: () => t});
  const s1 = secretOf((await a.login({auth: AUTH, create: true})).token);
  const s2 = secretOf((await a.login({auth: AUTH})).token);
  const h1 = await a.session(s1);
  await a.session(s2);
  await assert.rejects(a.session('x'.repeat(43)), (e) => e.status === 401);
  await a.setAuth(h1, AUTH2);
  await a.session(s1);
  await assert.rejects(a.session(s2), (e) => e.status === 401);
  await assert.rejects(a.login({auth: AUTH}), (e) => e.status === 401);
  const s3 = secretOf((await a.login({auth: AUTH2})).token);
  await a.logout(s3);
  await assert.rejects(a.session(s3), (e) => e.status === 401);
  t += 181 * 86_400_000;
  await assert.rejects(a.session(s1), (e) => e.status === 401);
});

test('置く・読む・一覧・消す（R2 には アカウント/名前 で置く。名前の形を確かめる）', async () => {
  const {a, bucket} = account();
  await a.login({auth: AUTH, create: true});
  assert.deepEqual(await a.put('manifest', new Uint8Array([1, 2, 3])), {id: 'manifest'});
  await a.put('f-abc', new Uint8Array(10));
  await a.put('manifest', new Uint8Array([4, 5])); // 入れ替える
  assert.deepEqual(a.list(), [
    {id: 'f-abc', name: 'f-abc', size: 10},
    {id: 'manifest', name: 'manifest', size: 2}
  ]);
  assert.deepEqual([...(await a.get('manifest')).body], [4, 5]);
  assert.ok(bucket.m.has(`${ACCT}/manifest`));
  await assert.rejects(a.put('../x', new Uint8Array(1)), (e) => e.status === 400);
  await assert.rejects(a.put('a/b', new Uint8Array(1)), (e) => e.status === 400);
  await a.remove('f-abc');
  await assert.rejects(a.get('f-abc'), (e) => e.status === 404);
  assert.deepEqual(a.me(), {paid: false, until: null, quota: FREE_QUOTA, count: 1, used: 2});
});

test('量：無料版は 200 MB まで（小さい記録は少し超えても置ける）。有料版の証明で 5 GB になり、期限が来たら戻る', async () => {
  let t = Date.parse('2026-12-10T00:00:00Z');
  const until = Date.parse('2027-01-10T00:00:00Z');
  const {a} = account({now: () => t, verifyPlan: async (c) => (c === 'GOOD' ? {ok: true, id: 1, until} : {ok: false})});
  await a.login({auth: AUTH, create: true});
  // 大きさだけを見る（中身は作らない）
  const big = (n) => ({byteLength: n});
  await assert.rejects(a.put('f-0', big(96_000_000)), (e) => e.status === 413); // 1 つは 95 MB まで
  await a.put('f-a', big(90_000_000));
  await a.put('f-b', big(90_000_000));
  await a.put('f-1', big(FREE_QUOTA - 180_000_100));
  await assert.rejects(a.put('f-2', big(200)), (e) => e.status === 413 && e.extra.quota === true);
  await a.put('c-dev-1', big(5000)); // 小さい記録は置ける
  await assert.rejects(a.put('c-dev-2', big(GRACE)), (e) => e.status === 413);
  await a.put('f-1', big(10)); // 小さくする入れ替えはいつでも
  await assert.rejects(a.linkPlan('BAD'), (e) => e.status === 400);
  assert.deepEqual(await a.linkPlan('GOOD'), {paid: true, until: new Date(until).toISOString(), quota: PAID_QUOTA});
  await a.put('f-2', big(90_000_000));
  await a.put('f-3', big(90_000_000));
  t = until + 1;
  assert.equal(a.me().paid, false);
  await assert.rejects(a.put('f-4', big(10)), (e) => e.status === 413);
  await a.remove('f-2'); // 消すのはいつでも
});

test('有料版の証明（PN1-…）の署名を確かめる', async () => {
  const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64');
  const other = crypto.generateKeyPairSync('ed25519');
  const code = (key, expDays) => {
    const p = encodePayload({id: 7, expDays});
    return CODE_PREFIX + toBase32(Buffer.concat([p, crypto.sign(null, p, key)]));
  };
  const verify = planVerifier([pub]);
  const exp = Math.floor(Date.parse('2027-03-01T00:00:00Z') / 86_400_000);
  assert.deepEqual(await verify(code(privateKey, exp)), {ok: true, id: 7, until: (exp + 1) * 86_400_000});
  assert.deepEqual(await verify(code(other.privateKey, exp)), {ok: false});
  assert.deepEqual(await verify('PN1-AAAA'), {ok: false});
});

test('アカウントを消す：置いたもの（表にないものも）とログインを消す', async () => {
  const {a, bucket} = account();
  const s = secretOf((await a.login({auth: AUTH, create: true})).token);
  await a.put('db', new Uint8Array(3));
  bucket.m.set(`${ACCT}/stray`, new Uint8Array(1));
  bucket.m.set('ffffffffffffffffffffffffffffffff/db', new Uint8Array(1)); // ほかの人のもの
  await a.destroy();
  assert.deepEqual([...bucket.m.keys()], ['ffffffffffffffffffffffffffffffff/db']);
  await assert.rejects(a.session(s), (e) => e.status === 401);
  assert.equal(a.exists(), false);
});

test('入口：ログインはメールアドレスで振り分け、ほかは印で。HTTP で置く・読む・一覧', async () => {
  const email = 'hanako@example.com';
  const acct = await accountOf(email);
  const bucket = memBucket();
  const acc = createSyncAccount({sql: memSql(), bucket, acct, verifyPlan: async () => ({ok: false})});
  const call = async (method, path, {token, body, raw} = {}) => {
    const req = new Request(`https://api.daigakunote.com${path}`, {
      method,
      headers: {
        ...(token ? {Authorization: `Bearer ${token}`} : {}),
        ...(raw ? {} : {'Content-Type': 'application/json'})
      },
      body: raw ?? (body ? JSON.stringify(body) : undefined)
    });
    const route = await routeOf(req.clone());
    assert.equal(route.acct, acct);
    return handleAccount(req, acc, route);
  };
  await assert.rejects(routeOf(new Request('https://x/sync/files')), (e) => e.status === 401);
  await assert.rejects(
    routeOf(new Request('https://x/sync/login', {method: 'POST', body: JSON.stringify({email: 'nope'})})),
    (e) => e.status === 400
  );
  let r = await call('POST', '/sync/login', {body: {email, auth: AUTH}});
  assert.equal(r.status, 404);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
  r = await call('POST', '/sync/login', {body: {email: ' Hanako@Example.com', auth: AUTH, create: true}});
  const {token} = await r.json();
  r = await call('PUT', '/sync/files/keyring', {token, raw: new Uint8Array([9, 8, 7])});
  assert.deepEqual(await r.json(), {id: 'keyring'});
  r = await call('GET', '/sync/files', {token});
  assert.deepEqual(await r.json(), {files: [{id: 'keyring', name: 'keyring', size: 3}]});
  r = await call('GET', '/sync/files/keyring', {token});
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [9, 8, 7]);
  r = await call('GET', '/sync/me', {token});
  assert.equal((await r.json()).used, 3);
  r = await call('DELETE', '/sync/files/keyring', {token});
  assert.equal(r.status, 200);
  r = await call('GET', '/sync/files/keyring', {token});
  assert.equal(r.status, 404);
  r = await call('POST', '/sync/logout', {token});
  r = await call('GET', '/sync/files', {token});
  assert.equal(r.status, 401);
});

test('すぐ知らせる口（/sync/live）：印は副プロトコルで受ける。行ごとの変更が届いたら、送った端末のほかへ知らせる', async () => {
  const email = 'live@example.com';
  const acct = await accountOf(email);
  const acc = createSyncAccount({sql: memSql(), bucket: memBucket(), acct, verifyPlan: async () => ({ok: false})});
  const lives = [];
  const changed = [];
  const opts = {onLive: (d) => (lives.push(d), new Response(null, {status: 204})), onChanged: (d) => changed.push(d)};
  const send = async (req) => handleAccount(req, acc, await routeOf(req.clone()), opts);
  let r = await send(
    new Request('https://x/sync/login', {method: 'POST', body: JSON.stringify({email, auth: AUTH, create: true})})
  );
  const {token} = await r.json();
  // 副プロトコルの印で、ログインしたアカウントへ回る
  const liveReq = (t, upgrade = 'websocket') =>
    new Request('https://x/sync/live?d=pc-1', {
      headers: {Upgrade: upgrade, 'Sec-WebSocket-Protocol': `palettenote, t.${t}`}
    });
  assert.equal((await routeOf(liveReq(token))).acct, acct);
  await assert.rejects(routeOf(liveReq('nope')), (e) => e.status === 401);
  r = await send(liveReq(token));
  assert.equal(r.status, 204);
  assert.deepEqual(lives, ['pc-1']);
  r = await send(liveReq(token, 'h2c'));
  assert.equal(r.status, 426);
  // 違う印（外した・別のアカウントの形）は通さない
  r = await send(liveReq(`${acct}.${AUTH2}`));
  assert.equal(r.status, 401);
  // 行ごとの変更のかたまりだけ知らせる（送った端末の番号を渡す）
  const put = (name) =>
    send(
      new Request(`https://x/sync/files/${name}`, {
        method: 'PUT',
        headers: {Authorization: `Bearer ${token}`},
        body: new Uint8Array([1])
      })
    );
  await put('c-iPad-ab12-000001796900000-0000000012');
  await put('manifest');
  await put('f-abc');
  assert.deepEqual(changed, ['iPad-ab12']);
  assert.equal(changeDevice('c-0f1e-aa-000001796900000-0000000001'), '0f1e-aa');
  assert.equal(changeDevice('c-x-1-2'), null);
});
