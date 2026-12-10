// 管理者ページ（server/plan-worker/src/admin.js・registry.js。docs/ADMIN.md）：
// 会員の台帳・招待コードの発行と停止・会員の操作・Access の署名・月次レポート
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createRegistry, monthOf, monthRange, prevMonth} from '../server/plan-worker/src/registry.js';
import {accessVerifier, createAdmin, expDaysOf, makeCode, stripeStats} from '../server/plan-worker/src/admin.js';
import {createSyncAccount, planVerifier} from '../server/plan-worker/src/sync.js';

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
const A1 = '0123456789abcdef0123456789abcdef';
const A2 = 'fedcba9876543210fedcba9876543210';
const T0 = Date.parse('2026-12-10T00:00:00Z');

function serverKey() {
  const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
  return {
    sign: async (bytes) => new Uint8Array(crypto.sign(null, bytes, privateKey)),
    pub: publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64')
  };
}

test('月の境目は日本時間（2026-12 は 11/30 15:00 UTC から）', () => {
  const {start, end} = monthRange('2026-12');
  assert.equal(new Date(start).toISOString(), '2026-11-30T15:00:00.000Z');
  assert.equal(new Date(end).toISOString(), '2026-12-31T15:00:00.000Z');
  assert.equal(monthOf(Date.parse('2026-11-30T15:00:00Z')), '2026-12');
  assert.equal(monthOf(Date.parse('2026-11-30T14:59:59Z')), '2026-11');
  assert.equal(prevMonth('2027-01'), '2026-12');
  assert.throws(() => monthRange('2026-13'));
});

test('台帳：会員の登録・使った日・量・消す（メールアドレスは消し、数だけ残す）・探す', () => {
  let t = T0;
  const r = createRegistry({sql: memSql(), now: () => t});
  r.joined({acct: A1, email: 'taro@example.com', created: t});
  r.joined({acct: A2, email: 'hanako@example.com', created: t});
  t += 86_400_000;
  r.seen({acct: A1, used: 5000, count: 3, planUntil: t + 10 * 86_400_000});
  assert.equal(r.member(A1).used, 5000);
  assert.equal(r.member(A1).paid, true);
  assert.equal(r.members({q: 'taro'}).total, 1);
  assert.equal(r.members({filter: 'paid'}).members[0].acct, A1);
  assert.equal(r.members({filter: 'free'}).members[0].acct, A2);
  r.deleted(A2);
  assert.equal(r.member(A2).email, null);
  assert.ok(r.member(A2).deleted);
  assert.equal(r.members().total, 1);
  assert.equal(r.members({filter: 'deleted'}).total, 1);
  // 置き場から取り込む：知らない番号だけ足す
  assert.deepEqual(r.adopt([A1, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']), {added: 1});
  assert.equal(r.members({filter: 'nomail'}).total, 1);
  const s = r.stats('2026-12');
  assert.equal(s.newMembers, 3);
  assert.equal(s.deletedMembers, 1);
  assert.equal(s.activeMembers, 2);
  assert.equal(s.paidMembers, 1);
  assert.equal(s.storage, 5000);
});

test('台帳：招待コードを控え、使われたら数え、止めたら使ったアカウントを返す', () => {
  const t = T0;
  const r = createRegistry({sql: memSql(), now: () => t});
  r.joined({acct: A1, email: 'taro@example.com', created: t});
  r.addCode({id: 42, text: 'PN1-X', memo: 'ゼミ', until: t + 30 * 86_400_000, by: 'admin@example.com'});
  assert.deepEqual(r.redeemed({acct: A1, id: 42, until: t + 30 * 86_400_000}), {revoked: false});
  assert.equal(r.code(42).redeemed, 1);
  assert.equal(r.codes({state: 'live'}).codes.length, 1);
  assert.equal(r.redeemers(42)[0].email, 'taro@example.com');
  assert.equal(r.isRevoked(42), false);
  const out = r.revokeCode(42, 'admin@example.com');
  assert.deepEqual(out.accts, [A1]);
  assert.equal(r.isRevoked(42), true);
  assert.deepEqual(r.redeemed({acct: A2, id: 42, until: 1}), {revoked: true});
  assert.equal(r.codes({state: 'revoked'}).codes.length, 1);
  assert.equal(r.revokeCode(999, 'x'), null);
  r.log('admin@example.com', 'code.revoke', '42', {n: 1});
  assert.equal(r.audit()[0].action, 'code.revoke');
  r.saveReport('2026-11', {month: '2026-11', members: 1});
  assert.equal(r.report('2026-11').members, 1);
  assert.equal(r.reports().length, 1);
});

test('同期のアカウントと台帳：ログインでメールアドレスを登録・止めたコードは 403・付けたコード・消す', async () => {
  let t = T0;
  const registry = createRegistry({sql: memSql(), now: () => t});
  const until = T0 + 30 * 86_400_000;
  const verifyPlan = async (c) =>
    c === 'GOOD' ? {ok: true, id: 5, until} : c === 'GRANT' ? {ok: true, id: 9, until} : {ok: false};
  const a = createSyncAccount({sql: memSql(), bucket: memBucket(), acct: A1, verifyPlan, registry, now: () => t});
  await a.login({auth: AUTH, create: true, email: 'taro@example.com'});
  assert.equal(registry.member(A1).email, 'taro@example.com');
  // 有料版の証明を受け取る → 台帳にも使われたと残る
  assert.equal((await a.linkPlan('GOOD')).paid, true);
  assert.equal(registry.redeemers(5).length, 0); // 台帳に控えていないコード（サブスクリプションなど）は数えない…
  registry.addCode({id: 5, until});
  await a.linkPlan('GOOD');
  assert.equal(registry.redeemers(5).length, 1); // …控えてあれば数える
  // 止める → 受け取れない・外せる
  registry.revokeCode(5, 'admin');
  await assert.rejects(a.linkPlan('GOOD'), (e) => e.status === 403 && e.extra.revoked);
  assert.equal((await a.revoke(5)).paid, false);
  // 管理者が付ける：すぐ有料版、me に grant が出る
  assert.equal((await a.grant('GRANT', {id: 9, until})).paid, true);
  assert.equal(a.me().grant, 'GRANT');
  assert.equal(a.info().proofs.length, 1);
  await a.revoke(9);
  assert.equal(a.me().grant, undefined);
  assert.equal(a.me().paid, false);
  // ロックとログアウト
  for (let i = 0; i < 10; i++) await a.login({auth: 'B'.repeat(43)}).catch(() => {});
  assert.ok(a.info().lockedUntil);
  a.unlock();
  assert.equal(a.info().lockedUntil, null);
  assert.equal(a.info().sessions, 1);
  a.logoutAll();
  assert.equal(a.info().sessions, 0);
  // 1 日たって使うと、台帳の「使った日」が進む
  const {token} = await a.login({auth: AUTH});
  t += 2 * 86_400_000;
  await a.session(token.split('.')[1]);
  assert.equal(registry.member(A1).seen, new Date(t).toISOString());
  await a.destroy();
  assert.equal(registry.member(A1).email, null);
});

test('台帳に届かなくても、同期は止めない', async () => {
  const broken = {
    joined: async () => {
      throw new Error('down');
    },
    seen: async () => {
      throw new Error('down');
    },
    redeemed: async () => {
      throw new Error('down');
    },
    deleted: async () => {
      throw new Error('down');
    }
  };
  const a = createSyncAccount({
    sql: memSql(),
    bucket: memBucket(),
    acct: A1,
    verifyPlan: async () => ({ok: true, id: 1, until: T0 + 86_400_000}),
    registry: broken,
    now: () => T0,
    log: () => {}
  });
  await a.login({auth: AUTH, create: true, email: 'x@example.com'});
  assert.equal((await a.linkPlan('X')).paid, true);
  await a.destroy();
});

// ---- Cloudflare Access ----
async function accessKit() {
  const kp = await crypto.subtle.generateKey(
    {name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'},
    true,
    ['sign', 'verify']
  );
  const jwk = {...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1', alg: 'RS256'};
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = async (payload, {kid = 'k1', key = kp.privateKey} = {}) => {
    const head = `${b64({alg: 'RS256', kid})}.${b64(payload)}`;
    const sig = new Uint8Array(await crypto.subtle.sign({name: 'RSASSA-PKCS1-v1_5'}, key, Buffer.from(head)));
    return `${head}.${Buffer.from(sig).toString('base64url')}`;
  };
  let fetched = 0;
  const fetchFn = async (url) => {
    assert.equal(url, 'https://team.cloudflareaccess.com/cdn-cgi/access/certs');
    fetched++;
    return new Response(JSON.stringify({keys: [jwk]}));
  };
  return {jwt, fetchFn, fetched: () => fetched};
}
const req = (jwt, init = {}) =>
  new Request('https://api.daigakunote.com/admin/api/me', {
    ...init,
    headers: {...(jwt ? {'Cf-Access-Jwt-Assertion': jwt} : {}), ...(init.headers ?? {})}
  });

test('Access の署名：正しいものだけ通す（AUD・発行元・期限・鍵）。設定がなければ 503', async () => {
  const kit = await accessKit();
  const now = () => T0;
  const v = accessVerifier({team: 'team.cloudflareaccess.com', aud: 'AUD1', fetch: kit.fetchFn, now});
  const good = {
    aud: ['AUD1'],
    iss: 'https://team.cloudflareaccess.com',
    exp: T0 / 1000 + 600,
    email: 'Admin@Example.com'
  };
  assert.deepEqual(await v(req(await kit.jwt(good))), {email: 'admin@example.com'});
  await v(req(await kit.jwt(good)));
  assert.equal(kit.fetched(), 1); // 鍵は覚えておく
  const bad = async (payload, opts) => assert.rejects(v(req(await kit.jwt(payload, opts))), (e) => e.status === 403);
  await bad({...good, aud: ['OTHER']});
  await bad({...good, iss: 'https://evil.cloudflareaccess.com'});
  await bad({...good, exp: T0 / 1000 - 1});
  await bad({...good, email: undefined});
  await bad(good, {kid: 'nope'});
  const other = await crypto.subtle.generateKey(
    {name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'},
    true,
    ['sign']
  );
  await bad(good, {key: other.privateKey});
  await assert.rejects(v(req(null)), (e) => e.status === 403);
  const tampered = (await kit.jwt(good)).split('.');
  tampered[1] = Buffer.from(JSON.stringify({...good, email: 'evil@example.com'})).toString('base64url');
  await assert.rejects(v(req(tampered.join('.'))), (e) => e.status === 403);
  const unset = accessVerifier({team: '', aud: '', fetch: kit.fetchFn, now});
  await assert.rejects(unset(req(await kit.jwt(good))), (e) => e.status === 503);
});

test('期限：日数か日付（その日の終わり UTC）。範囲の外は断る', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const today = Math.floor(now / 86_400_000);
  assert.equal(expDaysOf({days: 30}, now), today + 30);
  assert.equal(expDaysOf({until: '2027-01-31'}, now), Date.UTC(2027, 0, 31) / 86_400_000);
  assert.throws(
    () => expDaysOf({days: 0}, now),
    (e) => e.status === 400
  );
  assert.throws(
    () => expDaysOf({until: '2026-12-01'}, now),
    (e) => e.status === 400
  );
  assert.throws(
    () => expDaysOf({until: '2026/12/31'}, now),
    (e) => e.status === 400
  );
});

// ---- 管理者の API ----
function adminKit({stripe} = {}) {
  const t = T0;
  const registry = createRegistry({sql: memSql(), now: () => t});
  const key = serverKey();
  const verifyPlan = planVerifier([key.pub]);
  const accounts = new Map();
  const accountOf = (acct) => {
    if (!accounts.has(acct))
      accounts.set(
        acct,
        createSyncAccount({sql: memSql(), bucket: memBucket(), acct, verifyPlan, registry, now: () => t})
      );
    return accounts.get(acct);
  };
  let n = 1000;
  const admin = createAdmin({
    verifyAccess: async (request) => {
      if (request.headers.get('Cf-Access-Jwt-Assertion') !== 'ok') throw Object.assign(new Error('no'), {status: 403});
      return {email: 'admin@example.com'};
    },
    registry,
    account: (acct) => {
      const a = accountOf(acct);
      return {
        info: async () => a.info(),
        logoutAll: async () => a.logoutAll(),
        unlock: async () => a.unlock(),
        grant: (code, o) => a.grant(code, o),
        revoke: (id) => a.revoke(id),
        destroy: () => a.destroy()
      };
    },
    sign: key.sign,
    randomId: () => n++,
    stripe: stripe ?? (async () => ({data: [], has_more: false})),
    verifyPlan,
    listAccts: async () => [A2],
    html: '<html>admin</html>',
    js: '/* js */',
    now: () => t
  });
  const call = async (path, body, headers = {}) => {
    const res = await admin.fetch(
      new Request(`https://api.daigakunote.com${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          'Cf-Access-Jwt-Assertion': 'ok',
          ...(body ? {'Content-Type': 'application/json', 'X-Admin-Request': '1'} : {}),
          ...headers
        },
        body: body ? JSON.stringify(body) : undefined
      })
    );
    return {
      status: res.status,
      data: res.headers.get('Content-Type')?.includes('json') ? await res.json() : await res.text(),
      res
    };
  };
  return {admin, registry, call, accountOf, verifyPlan, sign: key.sign};
}

test('管理者の API：Access を通らなければ入れない。送るときは決まったヘッダーが要る（CSRF）', async () => {
  const k = adminKit();
  const page = await k.call('/admin');
  assert.equal(page.status, 200);
  assert.match(page.res.headers.get('Content-Security-Policy'), /script-src 'self'/);
  assert.equal((await k.call('/admin/app.js')).data, '/* js */');
  assert.equal((await k.call('/admin/api/me', null, {'Cf-Access-Jwt-Assertion': 'no'})).status, 403);
  assert.equal((await k.call('/admin/api/codes', {days: 30}, {'X-Admin-Request': ''})).status, 403);
  assert.equal((await k.call('/admin/api/codes', {days: 30}, {'Sec-Fetch-Site': 'cross-site'})).status, 403);
  assert.deepEqual((await k.call('/admin/api/me')).data, {email: 'admin@example.com'});
});

test('管理者の API：招待コードを発行（サーバーの鍵で署名）・使われる・止めると使ったアカウントから外れる', async () => {
  const k = adminKit();
  const r = await k.call('/admin/api/codes', {days: 30, count: 2, memo: 'ゼミの友だち'});
  assert.equal(r.status, 200);
  assert.equal(r.data.codes.length, 2);
  const [c1] = r.data.codes;
  const v = await k.verifyPlan(c1.code);
  assert.equal(v.ok, true);
  assert.equal(v.id, c1.id);
  assert.equal(new Date(v.until).toISOString(), c1.until);
  assert.equal((await k.call('/admin/api/codes', {days: 30, count: 101})).status, 400);
  // 会員が使う
  const a = k.accountOf(A1);
  await a.login({auth: AUTH, create: true, email: 'taro@example.com'});
  await a.linkPlan(c1.code);
  assert.equal(a.me().paid, true);
  const list = await k.call('/admin/api/codes?state=live');
  assert.equal(list.data.codes.find((c) => c.id === c1.id).redeemed, 1);
  assert.equal((await k.call(`/admin/api/codes/${c1.id}`)).data.redeemers[0].email, 'taro@example.com');
  // 止める
  const rv = await k.call(`/admin/api/codes/${c1.id}/revoke`, {});
  assert.deepEqual(rv.data.accts, [A1]);
  assert.equal(a.me().paid, false);
  await assert.rejects(a.linkPlan(c1.code), (e) => e.status === 403);
  // ほかで発行したコード（同じ鍵）を貼って止める
  const other = await makeCode({id: 77, expDays: Math.floor(T0 / 86_400_000) + 5}, k.sign);
  const ro = await k.call('/admin/api/codes/revoke-text', {code: other});
  assert.equal(ro.status, 200);
  assert.equal(ro.data.code.kind, 'other');
  assert.equal(k.registry.isRevoked(77), true);
  assert.equal((await k.call('/admin/api/codes/revoke-text', {code: 'PN1-AAAA'})).status, 400);
  const audit = await k.call('/admin/api/audit');
  assert.deepEqual(
    audit.data.audit.map((x) => x.action),
    ['code.revoke', 'code.revoke', 'code.issue']
  );
});

test('管理者の API：会員の一覧・様子・有料版を付ける・ログアウト・消す（打ち直しが合わなければ消さない）', async () => {
  const k = adminKit();
  const a = k.accountOf(A1);
  await a.login({auth: AUTH, create: true, email: 'taro@example.com'});
  const list = await k.call('/admin/api/members?q=taro');
  assert.equal(list.data.total, 1);
  const d = await k.call(`/admin/api/members/${A1}`);
  assert.equal(d.data.member.email, 'taro@example.com');
  assert.equal(d.data.info.sessions, 1);
  const g = await k.call(`/admin/api/members/${A1}/grant`, {days: 60});
  assert.equal(g.status, 200);
  assert.equal(g.data.plan.paid, true);
  assert.equal(a.me().grant, g.data.code.code);
  assert.equal((await k.call(`/admin/api/members/${A1}`)).data.codes.length, 1);
  await k.call(`/admin/api/members/${A1}/logout`, {});
  assert.equal(a.info().sessions, 0);
  assert.equal((await k.call(`/admin/api/members/${A1}/delete`, {confirm: 'wrong@example.com'})).status, 400);
  assert.equal(a.info().exists, true);
  assert.equal((await k.call(`/admin/api/members/${A1}/delete`, {confirm: ' Taro@Example.com '})).status, 200);
  assert.equal(a.info().exists, false);
  assert.equal(k.registry.member(A1).email, null);
  assert.equal((await k.call('/admin/api/members/00000000000000000000000000000000')).status, 404);
  // 置き場から取り込む
  assert.deepEqual((await k.call('/admin/api/members/adopt', {})).data, {added: 1});
});

test('Stripe の月の数：売上・返金・手数料・契約の数・解約率・MRR', async () => {
  const {start, end} = monthRange('2026-12');
  const s = (sec) => Math.floor(sec / 1000);
  const price = {unit_amount: 300, currency: 'jpy', recurring: {interval: 'month', interval_count: 1}};
  const subs = [
    {id: 'sub_a', status: 'active', created: s(start) - 100, items: {data: [{price, quantity: 1}]}},
    {id: 'sub_b', status: 'canceled', created: s(start) - 100, ended_at: s(start) + 100, items: {data: [{price}]}},
    {id: 'sub_c', status: 'active', created: s(start) + 100, cancel_at_period_end: true, items: {data: [{price}]}},
    {id: 'sub_d', status: 'incomplete_expired', created: s(start) + 100, items: {data: [{price}]}}
  ];
  const calls = [];
  const stripe = async (method, path) => {
    calls.push(path);
    if (path.startsWith('/v1/invoices'))
      return {
        data: [
          {id: 'in_1', amount_paid: 300, currency: 'jpy'},
          {id: 'in_2', amount_paid: 300}
        ],
        has_more: false
      };
    if (path.startsWith('/v1/refunds'))
      return {data: [{id: 're_1', amount: 300, status: 'succeeded'}], has_more: false};
    if (path.startsWith('/v1/balance_transactions'))
      return {
        data: [
          {id: 'txn_1', fee: 11},
          {id: 'txn_2', fee: 11}
        ],
        has_more: false
      };
    if (path.startsWith('/v1/subscriptions'))
      return path.includes('starting_after')
        ? {data: subs.slice(2), has_more: false}
        : {data: subs.slice(0, 2), has_more: true};
    throw new Error(path);
  };
  const r = await stripeStats(stripe, {start, end}, end + 1);
  assert.deepEqual(r, {
    currency: 'jpy',
    gross: 600,
    refunded: 300,
    fees: 22,
    net: 278,
    invoices: 2,
    subsAtStart: 2,
    subsAtEnd: 2,
    newSubs: 1,
    endedSubs: 1,
    cancelScheduled: 1,
    churn: 0.5,
    mrr: 600
  });
  assert.ok(calls.some((p) => p.includes('starting_after=sub_b')));
});

test('月次レポート：前の月は保存できる。今月は途中なので保存しない。Stripe が読めなくても台帳の数は出す', async () => {
  const k = adminKit({
    stripe: async () => {
      throw new Error('forbidden');
    }
  });
  await k.accountOf(A1).login({auth: AUTH, create: true, email: 'taro@example.com'});
  const cur = await k.call('/admin/api/reports/2026-12/build', {});
  assert.equal(cur.data.partial, true);
  assert.match(cur.data.stripe.error, /Stripe から読めませんでした/);
  assert.equal(cur.data.newMembers, 1);
  assert.equal(k.registry.report('2026-12'), null);
  await k.call('/admin/api/reports/2026-11/build', {});
  assert.equal(k.registry.report('2026-11').month, '2026-11');
  assert.equal((await k.call('/admin/api/reports')).data.reports.length, 1);
  assert.equal((await k.call('/admin/api/summary')).data.month.members, 1);
  assert.equal((await k.call('/admin/api/reports/2026-99')).status, 500);
});

test('サブスクリプションの一覧：メールアドレスで会員とつなぐ', async () => {
  const k = adminKit({
    stripe: async (m, path) => {
      assert.match(path, /^\/v1\/subscriptions\?status=active&limit=50&expand\[\]=data\.customer/);
      return {
        data: [
          {
            id: 'sub_1',
            status: 'active',
            customer: {id: 'cus_1', email: 'Taro@Example.com'},
            created: T0 / 1000,
            items: {data: [{current_period_end: T0 / 1000 + 86400, price: {unit_amount: 300, currency: 'jpy'}}]},
            livemode: true
          }
        ],
        has_more: false
      };
    }
  });
  await k.accountOf(A1).login({auth: AUTH, create: true, email: 'taro@example.com'});
  const r = await k.call('/admin/api/subs?status=active');
  assert.equal(r.data.subs[0].member, A1);
  assert.equal(r.data.subs[0].email, 'taro@example.com');
  assert.equal(r.data.subs[0].amount, 300);
});
