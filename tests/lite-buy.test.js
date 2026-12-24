// ライトの購入：Apple への確かめ（server/plan-worker/src/apple.js・sync.js）と、アプリの購入の流れ（main/lite.js・lite-mac.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {EventEmitter} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {createAppStore, pickLite} from '../server/plan-worker/src/apple.js';
import {
  FREE_QUOTA,
  LITE_SLACK,
  LITE_TRIES,
  PAID_QUOTA,
  createSyncAccount,
  handleAccount,
  liteTokenOf,
  routeOf
} from '../server/plan-worker/src/sync.js';
import {createLite} from '../src/main/lite.js';
import {createMacStore} from '../src/main/lite-mac.js';
import {LITE_PRODUCT} from '../src/shared/lite.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-25T00:00:00Z');
const ACCT = '0123456789abcdef0123456789abcdef';
const jws = (v) => `h.${Buffer.from(JSON.stringify(v)).toString('base64url')}.s`;
const answer = ({status = 1, until = T0 + 30 * DAY, renew = 1, token, product = LITE_PRODUCT, original = '100'}) => ({
  data: [
    {
      lastTransactions: [
        {
          originalTransactionId: original,
          status,
          signedTransactionInfo: jws({
            productId: product,
            bundleId: 'jp.daigakunote.ipad',
            expiresDate: until,
            ...(token ? {appAccountToken: token} : {})
          }),
          signedRenewalInfo: jws({autoRenewStatus: renew, gracePeriodExpiresDate: until + 5 * DAY})
        }
      ]
    }
  ]
});

test('Apple の答え：有効・猶予・期限切れ・返金。ほかの商品は見ない', () => {
  const p = (o) => pickLite(answer(o));
  assert.deepEqual([p({}).active, p({}).willRenew, p({}).until], [true, true, T0 + 30 * DAY]);
  assert.equal(p({renew: 0}).willRenew, false);
  assert.equal(p({status: 4}).until, T0 + 35 * DAY);
  for (const status of [2, 3, 5]) assert.equal(p({status}).active, false);
  assert.equal(p({product: 'other'}), null);
  assert.equal(pickLite({}), null);
});

test('Apple に聞く：正しい署名の JWT を付ける。本番になければ Sandbox に聞く', async () => {
  const {publicKey, privateKey} = crypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});
  const key = privateKey.export({type: 'pkcs8', format: 'pem'});
  assert.equal(createAppStore({key, keyId: 'K'}), null); // そろわなければ使わない
  const asked = [];
  const make = (answers) =>
    createAppStore({
      key,
      keyId: 'KID',
      issuerId: 'ISS',
      now: () => T0,
      fetch: async (url, {headers}) => {
        asked.push(new URL(url).host);
        const [h, b, s] = headers.Authorization.slice(7).split('.');
        assert.ok(
          crypto.verify(
            'sha256',
            Buffer.from(`${h}.${b}`),
            {key: publicKey, dsaEncoding: 'ieee-p1363'},
            Buffer.from(s, 'base64url')
          )
        );
        assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), {alg: 'ES256', kid: 'KID', typ: 'JWT'});
        const c = JSON.parse(Buffer.from(b, 'base64url'));
        assert.deepEqual([c.iss, c.aud, c.bid], ['ISS', 'appstoreconnect-v1', 'jp.daigakunote.ipad']);
        const status = answers.shift();
        return new Response(JSON.stringify(status === 200 ? answer({}) : {}), {status});
      }
    });
  assert.equal((await make([200]).subscription('1')).active, true);
  assert.equal((await make([404, 200]).subscription('1')).active, true);
  assert.equal((await make([401, 200]).subscription('1')).active, true);
  assert.equal(await make([404, 404]).subscription('1'), null);
  await assert.rejects(make([500]).subscription('1'), /app store 500/);
  await assert.rejects(make([401, 401]).subscription('1'), /app store/);
  assert.deepEqual(asked.slice(0, 3), [
    'api.storekit.apple.com',
    'api.storekit.apple.com',
    'api.storekit-sandbox.apple.com'
  ]);
});

/** apple.now()：Apple の答え（投げれば、つながらない） */
async function server(apple) {
  const clock = {t: T0};
  const db = new DatabaseSync(':memory:');
  const objects = new Map();
  const asked = [];
  const a = createSyncAccount({
    sql: {exec: (q, ...x) => ({toArray: () => db.prepare(q).all(...x)})},
    bucket: {put: async (k, v) => void objects.set(k, v), delete: async () => {}, list: async () => ({objects: []})},
    acct: ACCT,
    verifyPlan: async () => ({ok: false}),
    now: () => clock.t,
    log: () => {},
    appStore: apple && {
      subscription: async (id) => {
        asked.push(id);
        const r = apple();
        return r && pickLite(r);
      }
    }
  });
  const {token} = await a.login({auth: 'A'.repeat(43), create: true});
  const call = async (method, path, body) => {
    const req = new Request(`https://x${path}`, {
      method,
      headers: {Authorization: `Bearer ${token}`},
      ...(body ? {body: JSON.stringify(body)} : {})
    });
    const res = await handleAccount(req, a, await routeOf(req.clone())).catch((e) => ({
      status: e.status,
      json: async () => ({error: e.message})
    }));
    return {status: res.status, ...(await res.json())};
  };
  return {
    a,
    clock,
    asked,
    call,
    me: () => call('GET', '/sync/me'),
    link: (t) => call('POST', '/sync/lite', {transaction: t})
  };
}

test('サーバー：自分の番号で申し込んだ購入だけ 5 GB になる', async () => {
  const mine = await liteTokenOf(ACCT);
  assert.match(mine, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.ok(!mine.replace(/-/g, '').includes(ACCT.slice(0, 8))); // アカウントの名前を Apple に渡さない
  let now = answer({token: 'ffffffff-0000-0000-0000-000000000000'});
  const s = await server(() => now);
  assert.equal((await s.me()).liteToken, mine);
  assert.equal((await s.link('123')).status, 409); // ほかの人の購入
  now = answer({});
  assert.equal((await s.link('123')).status, 409); // 番号のない購入
  assert.equal((await s.me()).quota, FREE_QUOTA);
  assert.equal((await s.link('../x')).status, 400);
  now = null;
  assert.equal((await s.link('123')).status, 404);
  now = answer({token: mine.toUpperCase()});
  const r = await s.link('123');
  assert.deepEqual([r.status, r.paid, r.quota], [200, true, PAID_QUOTA]);
  assert.deepEqual(r.lite, {until: new Date(T0 + 30 * DAY).toISOString(), willRenew: true});
  for (let i = 0; i < LITE_TRIES; i++) await s.link('1');
  assert.equal((await s.link('123')).status, 429);
});

test('サーバー：秘密がなければ売らない', async () => {
  const s = await server(null);
  assert.equal('liteToken' in (await s.me()), false);
  assert.equal((await s.link('123')).status, 503);
});

test('サーバー：更新・解約・返金・再開を聞き直す。Apple につながらないあいだは 3 日待つ', async () => {
  const token = await liteTokenOf(ACCT);
  let now = () => answer({token});
  const s = await server(() => now());
  await s.link('123');
  s.clock.t += 3600_000;
  await s.me();
  assert.equal(s.asked.length, 1); // 1 日に 1 度だけ
  now = () => answer({token, renew: 0});
  s.clock.t += DAY;
  assert.equal((await s.me()).lite.willRenew, false);
  // 期限が過ぎ、Apple につながらない
  now = () => {
    throw new Error('down');
  };
  s.clock.t = T0 + 31 * DAY;
  assert.equal((await s.me()).paid, true);
  s.clock.t = T0 + 30 * DAY + LITE_SLACK + 1;
  assert.equal((await s.me()).paid, false);
  now = () => answer({token, until: T0 + 60 * DAY});
  s.clock.t += DAY;
  assert.equal((await s.me()).paid, true); // 更新されていた
  now = () => answer({token, status: 5, until: T0 + 60 * DAY});
  s.clock.t += 2 * DAY;
  const r = await s.me(); // 返金
  assert.deepEqual([r.paid, r.quota, r.lite], [false, FREE_QUOTA, undefined]);
  now = () => answer({until: T0 + 90 * DAY}); // Apple の画面から申し込み直した（番号なしでも、前と同じ申し込み）
  s.clock.t += 2 * DAY;
  assert.equal((await s.me()).paid, true);
});

// ---- アプリ ----
function app({link = async () => {}, usage = {paid: false, liteToken: 'tok'}} = {}) {
  const st = {linked: true, usage, pending: [], done: [], bought: null, settings: new Map()};
  const lite = createLite({
    now: () => T0,
    repo: {getSetting: (k, d) => st.settings.get(k) ?? d, setSetting: (k, v) => void st.settings.set(k, v)},
    cloud: () => ({
      status: async () => ({linked: st.linked}),
      usage: async () => st.usage,
      linkLite: async (t) => (await link(t), {lite: {until: new Date(T0 + DAY).toISOString(), willRenew: true}})
    }),
    store: {
      price: async () => '¥350',
      buy: async (token) => ((st.bought = token), {state: 'purchased', transaction: '9'}),
      restore: async () => ['9'],
      pending: async () => st.pending,
      finish: async (t) => void st.done.push(t),
      listen: (fn) => (st.arrive = fn)
    }
  });
  return {st, lite};
}

test('アプリ：買ったらサーバーに渡し、届いてから済ませる', async () => {
  const {st, lite} = app();
  assert.deepEqual(await lite.buy(), {state: 'purchased'});
  assert.deepEqual([st.bought, st.done], ['tok', ['9']]);
  assert.equal((await lite.status(null)).sub.willRenew, true); // つながらないときは、最後に聞いたもの
});

test('アプリ：サーバーに届かなければ済ませず、あとで渡す', async () => {
  let down = true;
  const {st, lite} = app({
    link: async () => {
      if (down) throw new Error('down');
    }
  });
  assert.deepEqual(await lite.buy(), {state: 'linking'});
  assert.deepEqual(st.done, []);
  st.pending = ['9'];
  down = false;
  st.linked = false;
  await lite.flush();
  assert.deepEqual(st.done, []); // ログインするまで残す
  st.linked = true;
  await lite.flush();
  assert.deepEqual(st.done, ['9']);
});

test('アプリ：サーバーが確かめられない・もう有料・ログインしていないときは売らない', async () => {
  for (const usage of [{paid: false}, {paid: true, liteToken: 't'}]) {
    const {st, lite} = app({usage});
    await assert.rejects(lite.buy());
    assert.equal(st.bought, null);
  }
  const {st, lite} = app();
  st.linked = false;
  await assert.rejects(lite.buy(), /ログイン/);
  assert.equal((await lite.status({paid: false})).price, null);
});

test('Mac：購入・取り消し・承認待ち・復元', async () => {
  const iap = Object.assign(new EventEmitter(), {
    canMakePayments: () => true,
    getProducts: async () => [{formattedPrice: '¥350'}],
    purchaseProduct: async (id, o) => ((iap.asked = [id, o.username]), true),
    finished: [],
    finishTransactionByDate: (d) => iap.finished.push(d),
    restoreCompletedTransactions: () => iap.send('restored', {transactionIdentifier: '7', transactionDate: 'd7'})
  });
  iap.send = (transactionState, more = {}) =>
    iap.emit('transactions-updated', {}, [{payment: {productIdentifier: LITE_PRODUCT}, transactionState, ...more}]);
  const store = createMacStore({iap, openExternal: () => {}, quiet: 5, limit: 50});
  let arrived = 0;
  store.listen(() => arrived++);
  const buy = async (...a) => {
    const p = store.buy('tok');
    await new Promise((r) => setImmediate(r));
    iap.send('purchasing');
    iap.send(...a);
    return p;
  };
  assert.equal(await store.price(), '¥350');
  assert.deepEqual(await buy('purchased', {transactionIdentifier: '5', transactionDate: 'd5'}), {
    state: 'purchased',
    transaction: '5'
  });
  assert.deepEqual(iap.asked, [LITE_PRODUCT, 'tok']);
  assert.deepEqual([await store.pending(), iap.finished], [['5'], []]);
  await store.finish('5');
  assert.deepEqual([await store.pending(), iap.finished], [[], ['d5']]);
  assert.equal((await buy('failed', {errorCode: 2, transactionDate: 'x'})).state, 'cancelled');
  await assert.rejects(buy('failed', {errorCode: 0, errorMessage: 'だめ', transactionDate: 'y'}), /だめ/);
  assert.equal((await buy('deferred')).state, 'pending');
  assert.deepEqual(await store.restore(), ['7']);
  assert.equal(arrived, 0);
  iap.send('purchased', {transactionIdentifier: '8', transactionDate: 'd8'}); // 更新
  assert.equal(arrived, 1);
});
