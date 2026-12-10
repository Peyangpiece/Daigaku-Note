import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {HttpError, createPlanServer, periodEnd} from '../server/plan-worker/src/plan.js';
import {publicKeyFrom, verifyCode} from '../src/main/plan.js';

// サーバーの署名の鍵（テスト用）。本物は Cloudflare の秘密（SIGNING_KEY）
const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
const PUB = publicKeyFrom(publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64'));
const sign = async (bytes) => new Uint8Array(crypto.sign(null, bytes, privateKey));
const REF = 'abcdefghijklmnop1234';
const END = Math.floor(Date.parse('2027-01-15T10:00:00Z') / 1000);

function fakeStripe(subs, sessions = {}) {
  const calls = [];
  const stripe = async (method, path, form) => {
    calls.push([method, path, form]);
    const [p] = path.split('?');
    let m;
    if ((m = p.match(/^\/v1\/checkout\/sessions\/(.+)$/))) {
      const s = sessions[m[1]];
      if (!s) throw new HttpError(404, 'x');
      return {...s, subscription: subs[s.subscription] ?? s.subscription};
    }
    if ((m = p.match(/^\/v1\/subscriptions\/(.+)$/))) {
      const sub = subs[m[1]];
      if (!sub) throw new HttpError(404, 'x');
      if (method === 'POST') sub.metadata = {...sub.metadata, pn_key: form['metadata[pn_key]']};
      return sub;
    }
    if (p === '/v1/billing_portal/sessions') return {url: `https://billing.stripe.com/p/session/${form.customer}`};
    throw new Error(`unexpected ${path}`);
  };
  return {stripe, calls};
}
const memKv = () => {
  const m = new Map();
  return {get: async (k) => m.get(k) ?? null, put: async (k, v) => void m.set(k, v), m};
};
const server = (stripe, kv = memKv()) =>
  createPlanServer({stripe, kv, sign, randomId: () => 99, returnUrl: 'https://daigakunote.com/'});

test('支払いのあと：サブスクリプションにアプリの番号を付け、アプリが取りに来ると、期間の終わりまでの証明を出す', async () => {
  const subs = {
    sub_AAAAAAAA1: {
      id: 'sub_AAAAAAAA1',
      status: 'active',
      customer: 'cus_1',
      metadata: {},
      items: {data: [{current_period_end: END}]}
    }
  };
  const {stripe} = fakeStripe(subs, {
    cs_test_SESSION01: {
      mode: 'subscription',
      status: 'complete',
      client_reference_id: REF,
      subscription: 'sub_AAAAAAAA1'
    }
  });
  const kv = memKv();
  const s = server(stripe, kv);
  assert.deepEqual(await s.claim(REF), {pending: true}, '支払いの前は待つ');
  await s.done('cs_test_SESSION01');
  assert.equal(subs.sub_AAAAAAAA1.metadata.pn_key, REF);
  const r = await s.claim(REF);
  assert.equal(r.sub, 'sub_AAAAAAAA1');
  assert.equal(r.expiresAt, '2027-01-16T00:00:00.000Z', '期間の終わりの日（UTC）の終わりまで');
  const v = verifyCode(r.token, {publicKey: PUB, now: new Date('2027-01-15T23:00:00Z')});
  assert.equal(v.ok, true);
  assert.equal(v.expired, false);
  assert.equal(verifyCode(r.token, {publicKey: PUB, now: new Date('2027-01-16T00:00:00Z')}).expired, true);
  // 同じ支払いの画面を開き直しても大丈夫
  await s.done('cs_test_SESSION01');
});

test('更新：番号が合うときだけ。解約して期間が終わったら出さない', async () => {
  const subs = {
    sub_AAAAAAAA1: {
      id: 'sub_AAAAAAAA1',
      status: 'active',
      customer: 'cus_1',
      metadata: {pn_key: REF},
      current_period_end: END
    }
  };
  const s = server(fakeStripe(subs).stripe);
  assert.equal((await s.renew('sub_AAAAAAAA1', REF)).status, 'active');
  await assert.rejects(s.renew('sub_AAAAAAAA1', 'zzzzzzzzzzzzzzzzzzzz'), {status: 403});
  await assert.rejects(s.renew('sub_x', REF), {status: 400});
  subs.sub_AAAAAAAA1.status = 'canceled';
  await assert.rejects(s.renew('sub_AAAAAAAA1', REF), {status: 410});
  assert.equal(periodEnd(subs.sub_AAAAAAAA1), END, '古い版の形（期間の終わりがサブスクリプションにある）');
});

test('支払いが終わっていない・アプリからでない・別のアプリの番号の支払いは受けない', async () => {
  const subs = {
    sub_AAAAAAAA1: {
      id: 'sub_AAAAAAAA1',
      status: 'active',
      metadata: {pn_key: 'other-other-other-1'},
      current_period_end: END
    }
  };
  const {stripe} = fakeStripe(subs, {
    cs_test_OPEN0001: {mode: 'subscription', status: 'open', client_reference_id: REF, subscription: null},
    cs_test_NOREF001: {
      mode: 'subscription',
      status: 'complete',
      client_reference_id: null,
      subscription: 'sub_AAAAAAAA1'
    },
    cs_test_OTHER001: {
      mode: 'subscription',
      status: 'complete',
      client_reference_id: REF,
      subscription: 'sub_AAAAAAAA1'
    }
  });
  const s = server(stripe);
  await assert.rejects(s.done('cs_test_OPEN0001'), {status: 409});
  await assert.rejects(s.done('cs_test_NOREF001'), {status: 400});
  await assert.rejects(s.done('cs_test_OTHER001'), {status: 409});
  await assert.rejects(s.done('bad'), {status: 400});
});

test('サブスクリプションの管理の画面：番号が合えば Stripe の管理画面の URL を返す', async () => {
  const subs = {
    sub_AAAAAAAA1: {
      id: 'sub_AAAAAAAA1',
      status: 'active',
      customer: 'cus_9',
      metadata: {pn_key: REF},
      current_period_end: END
    }
  };
  const s = server(fakeStripe(subs).stripe);
  assert.equal((await s.portal('sub_AAAAAAAA1', REF)).url, 'https://billing.stripe.com/p/session/cus_9');
  await assert.rejects(s.portal('sub_AAAAAAAA1', 'nonononononononononono'), {status: 403});
});
