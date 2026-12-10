import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/main/db/db.js';
import {Repo} from '../src/main/db/repo.js';
import {FileManager} from '../src/main/sync/files.js';
import {createFolders} from '../src/main/folders.js';
import {JobRunner} from '../src/main/jobs.js';
import {Scheduler} from '../src/main/scheduler.js';
import {LMS_TERMS_VERSION} from '../src/shared/lms-terms.js';
import {
  CODE_PREFIX,
  FREE_LIMITS,
  LIMIT_MESSAGE,
  encodePayload,
  decodePayload,
  fromBase32,
  normalizeCode,
  roomFor,
  toBase32
} from '../src/shared/plan.js';
import {PLAN_PUBLIC_KEY, PLAN_SERVER_PUBLIC_KEY, createPlan, publicKeyFrom, verifyCode} from '../src/main/plan.js';

// テスト用の鍵（本物の鍵は開発者の Mac にだけある。scripts/plan-code.mjs）
const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
const PUB = publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64');
const DAY = 86_400_000;
const issue = ({expDays, id = 7, key = privateKey}) => {
  const payload = encodePayload({id, expDays});
  return CODE_PREFIX + toBase32(Buffer.concat([payload, crypto.sign(null, payload, key)]));
};
const today = () => Math.floor(Date.now() / DAY);
// サーバー（server/plan-worker）の鍵（テスト用）
const server = crypto.generateKeyPairSync('ed25519');
const SERVER_PUB = server.publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64');
const BUY = 'https://buy.stripe.com/test_abc';
const planWith = (repo, more = {}) => createPlan({repo, publicKey: PUB, serverKey: SERVER_PUB, buyUrl: BUY, ...more});

test('base32：行って戻ると同じ。読めない字は null', () => {
  for (const n of [0, 1, 5, 9, 73]) {
    const b = crypto.randomBytes(n);
    assert.deepEqual(Buffer.from(fromBase32(toBase32(b))), b);
  }
  assert.equal(fromBase32('ABC0'), null, '0 は使わない');
  assert.equal(fromBase32('ABCI'), null, 'I は使わない');
});

test('コードの読み替え：小文字・空白・ハイフン・PN1 の有無', () => {
  assert.equal(normalizeCode(' pn1-abcde-fgh '), 'ABCDEFGH');
  assert.equal(normalizeCode('ABCDE FGH'), 'ABCDEFGH');
  assert.equal(normalizeCode('PN1ABC'), 'ABC');
  assert.deepEqual(decodePayload(encodePayload({id: 42, expDays: 20000})), {id: 42, expDays: 20000});
  assert.equal(decodePayload(new Uint8Array(9)), null, '版が 1 でなければ読まない');
});

test('署名を確かめる：正しい・期限切れ・書き換え・別の鍵', () => {
  const key = publicKeyFrom(PUB);
  const ok = verifyCode(issue({expDays: today() + 30}), {publicKey: key});
  assert.equal(ok.ok, true);
  assert.equal(ok.expired, false);
  assert.equal(ok.id, 7);
  // 期限の日の終わり（UTC）まで使える
  const exp = today() + 1;
  assert.equal(verifyCode(issue({expDays: exp}), {publicKey: key, now: new Date((exp + 1) * DAY - 1)}).expired, false);
  assert.equal(verifyCode(issue({expDays: exp}), {publicKey: key, now: new Date((exp + 1) * DAY)}).expired, true);
  // 1 字書き換えると使えない
  const code = issue({expDays: today() + 30});
  const last = code.at(-3);
  const bad = code.slice(0, -3) + (last === 'A' ? 'B' : 'A') + code.slice(-2);
  assert.equal(verifyCode(bad, {publicKey: key}).ok, false);
  // 別の鍵で作ったコード
  const other = crypto.generateKeyPairSync('ed25519').privateKey;
  assert.equal(verifyCode(issue({expDays: today() + 30, key: other}), {publicKey: key}).ok, false);
  assert.equal(verifyCode('PN1-ABC', {publicKey: key}).ok, false);
  assert.equal(verifyCode('', {publicKey: key}).ok, false);
});

test('アプリに入れる公開鍵は 32 バイト（秘密鍵は入れない）', () => {
  assert.ok(publicKeyFrom(PLAN_PUBLIC_KEY), '招待コードの鍵');
  assert.ok(publicKeyFrom(PLAN_SERVER_PUBLIC_KEY), 'サーバーの鍵');
  assert.equal(publicKeyFrom('abc'), null);
});

async function setup(t, {key = PUB} = {}) {
  const base = await mkdtemp(path.join(tmpdir(), 'dn-plan-'));
  t.after(() => rm(base, {recursive: true, force: true}));
  const root = path.join(base, 'root');
  await mkdir(root);
  const {db} = await openDatabase(':memory:');
  const repo = new Repo(db);
  repo.upsertTerm({
    id: '2026-fall',
    label: '秋学期',
    year: 2026,
    folder: '2026_秋学期',
    start_date: '2026-10-01',
    end_date: '2027-03-31',
    rounds: 15,
    holidays_json: '[]'
  });
  const plan = createPlan({repo, publicKey: key, serverKey: SERVER_PUB, buyUrl: key ? BUY : null});
  const folders = createFolders({repo, rootDir: () => root, today: () => '2026-10-20', plan: () => plan});
  const files = new FileManager({repo, root: () => root, trash: async (f) => rm(f, {force: true}), plan});
  const course = await folders.create({name: 'ゼミ', scope: 'always', mode: 'new'});
  const term = repo.get('term', course.term_id);
  const add = (name, source) =>
    files.addOwn({term, course, round: folders.roundOf(course), name, data: Buffer.from(`%PDF ${name}`), source});
  return {repo, plan, folders, files, course, add};
}

test('買う場所や公開鍵がなければ制限しない（準備ができるまでは今までどおり）', async (t) => {
  const {plan, add} = await setup(t, {key: null});
  for (let i = 0; i < 5; i++) assert.equal((await add(`a${i}.pdf`)).result, 'saved');
  const s = plan.status();
  assert.equal(s.enforced, false);
  assert.equal(s.paid, true);
  assert.equal(plan.lmsAllowed(), true);
  assert.throws(() => plan.redeem('PN1-AAAA'), /まだ使えません/);
});

test('制限をかける前（買う場所がない）でも、招待コードは入れられる（同期のサーバーに置ける量のため。v0.36.1）', async (t) => {
  const {repo} = await setup(t);
  const plan = createPlan({repo, publicKey: PUB, serverKey: SERVER_PUB, buyUrl: null});
  assert.equal(plan.status().enforced, false);
  assert.equal(plan.status().via, null);
  const s = plan.redeem(issue({expDays: today() + 30}));
  assert.deepEqual([s.enforced, s.paid, s.via, s.proven], [false, true, 'code', true]);
  assert.equal(repo.getSetting('plan.code', null) !== null, true, '同期のアカウントに渡すため残す');
  assert.throws(() => plan.redeem('PN1-AAAA'), /形が違います|使えません/);
});

test('無料版：資料は 3 つ・ノートは 3 つまで。別々に数え、消した資料は数えない。同じ中身はそのまま', async (t) => {
  const {repo, plan, add} = await setup(t);
  for (let i = 0; i < FREE_LIMITS.materials; i++) await add(`a${i}.pdf`);
  await assert.rejects(add('a9.pdf'), {message: LIMIT_MESSAGE.materials});
  assert.equal((await add('a0.pdf')).result, 'dup', '同じ中身は「もうあります」のまま');
  for (let i = 0; i < FREE_LIMITS.notes; i++) assert.equal((await add(`n${i}.pdf`, 'note')).result, 'saved');
  await assert.rejects(add('n9.pdf', 'note'), {message: LIMIT_MESSAGE.notes});
  assert.deepEqual(plan.status().usage, {materials: 3, notes: 3});
  // 1 つ消すと、また 1 つ入れられる
  const one = repo.db.prepare("SELECT id FROM material WHERE source = 'upload' LIMIT 1").get();
  repo.updateMaterial(one.id, {status: 'removed'});
  assert.equal((await add('a9.pdf')).result, 'saved');
  assert.equal(plan.lmsAllowed(), false);
});

test('有料版のコード：入れると制限がなくなり、外すと戻る。期限切れ・違うコードは入れられない', async (t) => {
  const {repo, plan, add} = await setup(t);
  assert.throws(() => plan.redeem('PN1-ABCDE'), /形が違います/);
  assert.throws(() => plan.redeem(issue({expDays: today() - 1})), /期限が切れています/);
  const s = plan.redeem(issue({expDays: today() + 30}).toLowerCase());
  assert.equal(s.paid, true);
  assert.match(s.code, /^PN1-…/);
  assert.ok(!JSON.stringify(s).includes(repo.getSetting('plan.code')), 'コードの全体は画面に返さない');
  for (let i = 0; i < 5; i++) await add(`a${i}.pdf`);
  assert.equal(plan.lmsAllowed(), true);
  // 有料版のあいだに増やしたものは、無料版に戻っても使える（新しく増やせないだけ）
  plan.remove();
  assert.equal(plan.status().paid, false);
  assert.equal(plan.status().usage.materials, 5);
  assert.equal(plan.room('materials'), 0);
  await assert.rejects(add('b.pdf'), {code: 'plan-limit'});
});

test('有料版の期限が過ぎたら無料版に戻る', async (t) => {
  const {repo} = await setup(t);
  let now = new Date();
  const plan = planWith(repo, {now: () => now});
  plan.redeem(issue({expDays: today() + 2}));
  assert.equal(plan.status().paid, true);
  now = new Date((today() + 3) * DAY);
  const s = plan.status();
  assert.equal(s.paid, false);
  assert.equal(s.expired, true);
});

test('自分のフォルダ：無料版の数を超えた新しいファイルは記録しない（ファイルはそのまま）', async (t) => {
  const {repo, folders, course} = await setup(t);
  for (let i = 0; i < 5; i++) await writeFile(path.join(course.dir, `f${i}.pdf`), `%PDF ${i}`);
  const r = await folders.scan(course.id);
  assert.equal(r.added, 3);
  assert.equal(r.limited, 2);
  const live = repo.listMaterials(course.id).filter((m) => m.status === 'ok');
  assert.equal(live.length, 3);
  // 読み直しても増えない・消えない
  const again = await folders.scan(course.id);
  assert.equal(again.added, 0);
  assert.equal(again.removed, 0);
});

test('無料版の数：roomFor', () => {
  assert.equal(roomFor({paid: false}, {materials: 1}, 'materials'), 2);
  assert.equal(roomFor({paid: false}, {materials: 7}, 'materials'), 0);
  assert.equal(roomFor({paid: true}, {materials: 7}, 'materials'), Infinity);
});

test('無料版：LMS の同期のジョブは動かさず知らせる。スケジューラは積まない', async () => {
  let ran = 0;
  const ctx = {
    repo: {
      listTerms: () => [{id: 't', start_date: '2000-01-01', end_date: '2999-12-31'}],
      listConnections: () => [{id: 'a', kind: 'api', label: 'Moodle', status: 'ok'}],
      getSetting: (k) => (k === 'lms.terms' ? {version: LMS_TERMS_VERSION} : null)
    },
    registry: {forConnection: () => 'x'},
    engine: {run: async () => ran++},
    plan: {lmsAllowed: () => false}
  };
  const r = await new JobRunner(ctx).run({kind: 'sync', payload: {}});
  assert.equal(r.status, 'plan-required');
  assert.equal(r.message, LIMIT_MESSAGE.lms);
  assert.equal(ran, 0);

  const settings = new Map();
  const queued = [];
  const sctx = {
    repo: {
      getSetting: (k, d) => (settings.has(k) ? settings.get(k) : d),
      setSetting: (k, v) => settings.set(k, v),
      listConnections: () => [{id: 'c', kind: 'recipe', status: 'ok'}],
      listTerms: () => [],
      listCourses: () => []
    },
    jobs: {enqueue: (kind, p) => queued.push([kind, p])},
    plan: {lmsAllowed: () => false}
  };
  new Scheduler(sctx, {now: () => new Date('2026-10-20T09:00:00Z')}).tick();
  assert.ok(!queued.some(([k]) => k === 'sync'));
  sctx.plan.lmsAllowed = () => true;
  settings.clear();
  new Scheduler(sctx, {now: () => new Date('2026-10-20T09:00:00Z')}).tick();
  assert.ok(queued.some(([k]) => k === 'sync'));
});

// サーバーの代わり：/claim・/renew・/portal に答える。token はサーバーの鍵で署名した期限 expDays の証明
function fakeServer() {
  const st = {paid: false, expDays: today() + 30, status: 'active', calls: [], gone: false};
  const token = () => {
    const payload = encodePayload({id: 1, expDays: st.expDays});
    return CODE_PREFIX + toBase32(Buffer.concat([payload, crypto.sign(null, payload, server.privateKey)]));
  };
  const answer = (status, data) => ({ok: status < 300, status, json: async () => data});
  st.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const p = new URL(url).pathname;
    st.calls.push([p, body]);
    if (st.down) throw new Error('offline');
    if (p === '/claim')
      return answer(200, st.paid ? {token: token(), sub: 'sub_TEST1234', status: st.status} : {pending: true});
    if (p === '/renew')
      return st.gone ? answer(410, {error: 'x'}) : answer(200, {token: token(), sub: body.sub, status: st.status});
    if (p === '/portal') return answer(200, {url: 'https://billing.stripe.com/p/session/x'});
    return answer(404, {});
  };
  return st;
}

test('サブスクリプション：買う画面にアプリの番号を付け、支払いが済むと有料版になる', async (t) => {
  const {repo} = await setup(t);
  const srv = fakeServer();
  const plan = planWith(repo, {fetch: srv.fetch});
  const {url} = plan.buy();
  const ref = new URL(url).searchParams.get('client_reference_id');
  assert.ok(url.startsWith(BUY));
  assert.match(ref, /^[A-Za-z0-9_-]{16,64}$/);
  assert.equal(plan.status().pending, true);
  assert.equal((await plan.refresh()).paid, false, 'まだ支払っていない');
  srv.paid = true;
  const s = await plan.refresh();
  assert.equal(s.paid, true);
  assert.equal(s.via, 'sub');
  assert.equal(s.pending, false);
  assert.deepEqual(srv.calls.at(-1), ['/claim', {ref}]);
  assert.equal(plan.lmsAllowed(), true);
  assert.equal((await plan.portal()).url, 'https://billing.stripe.com/p/session/x');
  assert.ok(!JSON.stringify(plan.status()).includes(ref), '番号は画面に返さない');
});

test('サブスクリプション：期限が近づくと更新し、解約して期間が終わったら無料版に戻る', async (t) => {
  const {repo} = await setup(t);
  const srv = fakeServer();
  let now = new Date();
  const plan = planWith(repo, {fetch: srv.fetch, now: () => now});
  plan.buy();
  srv.paid = true;
  srv.expDays = today() + 3;
  await plan.refresh();
  srv.calls.length = 0;
  // 期限まで 7 日を切っている：更新を頼む
  srv.expDays = today() + 33;
  await plan.refresh();
  assert.equal(srv.calls[0][0], '/renew');
  assert.equal(new Date(plan.status().expiresAt).getTime(), (today() + 34) * DAY);
  // 期限まで遠いあいだは聞かない
  srv.calls.length = 0;
  await plan.refresh();
  assert.equal(srv.calls.length, 0);
  // つながらなくても、持っている証明の期限までは有料版
  srv.down = true;
  now = new Date((today() + 30) * DAY);
  assert.equal((await plan.refresh()).paid, true);
  // 解約して期間が終わった
  srv.down = false;
  srv.gone = true;
  now = new Date((today() + 35) * DAY);
  const s = await plan.refresh();
  assert.equal(s.paid, false);
  assert.equal(repo.getSetting('plan.sub', null), null);
});

test('サブスクリプション：署名が違う証明は受け取らない・招待コードと両方あれば遅い方の期限', async (t) => {
  const {repo} = await setup(t);
  const plan = planWith(repo, {
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({token: issue({expDays: today() + 90}), sub: 'sub_X1234567'})
    })
  });
  plan.buy();
  assert.equal((await plan.refresh()).paid, false, '招待コードの鍵で署名したものはサブスクリプションの証明にならない');
  plan.redeem(issue({expDays: today() + 10}));
  const srv = fakeServer();
  srv.paid = true;
  const both = planWith(repo, {fetch: srv.fetch});
  both.buy();
  const s = await both.refresh();
  assert.equal(s.via, 'sub');
  assert.equal(new Date(s.expiresAt).getTime(), (today() + 31) * DAY);
});

test('管理者ページの招待コード（サーバーの鍵で署名）も入れられる。止められたら 1 日 1 度の確認で外す（v0.37.0）', async (t) => {
  const {repo} = await setup(t);
  let now = new Date();
  const calls = [];
  let revoked = false;
  const plan = planWith(repo, {
    now: () => now,
    fetch: async (url, init) => {
      calls.push([new URL(url).pathname, JSON.parse(init.body)]);
      return {ok: true, status: 200, json: async () => ({revoked})};
    }
  });
  const code = issue({expDays: today() + 30, id: 99, key: server.privateKey});
  assert.equal(plan.redeem(code).via, 'code');
  await plan.refresh();
  assert.deepEqual(calls[0], ['/code/status', {code: toBase32(fromBase32(normalizeCode(code)))}]);
  await plan.refresh();
  assert.equal(calls.filter((c) => c[0] === '/code/status').length, 1, '1 日に 1 度だけ');
  revoked = true;
  now = new Date(now.getTime() + DAY + 1000);
  const s = await plan.refresh();
  assert.equal(s.paid, false);
  assert.equal(s.code, null);
  assert.match(s.revoked, /^PN1-…/);
  // 入れ直すと知らせは消える
  plan.redeem(issue({expDays: today() + 30, id: 100}));
  assert.equal(plan.status().revoked, null);
});

test('管理者が付けたコードを受け取る：サーバーの鍵で署名・期限が今より遅いときだけ（v0.37.0）', async (t) => {
  const {repo} = await setup(t);
  const plan = planWith(repo);
  assert.equal(
    plan.adopt(issue({expDays: today() + 30})),
    false,
    '開発者の Mac の鍵は受け取らない（管理者ページはサーバーの鍵）'
  );
  assert.equal(plan.adopt(issue({expDays: today() - 1, key: server.privateKey})), false, '期限切れ');
  const g = issue({expDays: today() + 30, id: 5, key: server.privateKey});
  assert.equal(plan.adopt(g), true);
  assert.equal(plan.status().via, 'code');
  assert.equal(plan.adopt(g), false, '同じもの');
  assert.equal(plan.adopt(issue({expDays: today() + 10, id: 6, key: server.privateKey})), false, '今より早い');
  assert.equal(plan.adopt(issue({expDays: today() + 60, id: 7, key: server.privateKey})), true);
});
