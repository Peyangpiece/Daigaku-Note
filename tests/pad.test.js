// iPad のアプリの中の窓口（src/local/client.js が使う main/mobile/pad.js）：知らせの受け渡し・窓口の通し方
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createPadApi, createPadHub} from '../src/main/mobile/pad.js';
import {PAD_DENY, PAD_EXTRA, PAD_LOCAL, PAD_QUIET, PALM_SIZE, contactSize} from '../src/shared/pad-channels.js';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const C1 = 'client-aaaaaaaa';
const C2 = 'client-bbbbbbbb';

function fakeRepo(rows = {}) {
  const settings = new Map();
  return {
    getSetting: (k, d) => (settings.has(k) ? structuredClone(settings.get(k)) : d),
    setSetting: (k, v) => settings.set(k, structuredClone(v)),
    get: (_t, id) => rows[id] ?? null,
    updateMaterial: (id, patch) => Object.assign(rows[id], patch)
  };
}
// ---- 知らせ ----
test('hub：知らせは画面ごとに貯め、受け取り済み（after）までは消す。待っていればすぐ返す', async () => {
  const hub = createPadHub();
  assert.deepEqual(await hub.poll('d1', C1, 0, 0), {events: [], reset: false, last: 0});
  hub.push('state.changed', {});
  hub.push('sync.progress', {n: 1});
  let r = await hub.poll('d1', C1, 0, 0);
  assert.deepEqual(
    r.events.map((e) => [e.seq, e.ch]),
    [
      [1, 'state.changed'],
      [2, 'sync.progress']
    ]
  );
  r = await hub.poll('d1', C1, 2, 0);
  assert.equal(r.events.length, 0);
  // 待っている間に知らせが来たら、すぐ返す
  const waiting = hub.poll('d1', C1, 2, 5000);
  setTimeout(() => hub.push('quiz.finished', {ok: true}), 10);
  const t0 = Date.now();
  r = await waiting;
  assert.ok(Date.now() - t0 < 1000);
  assert.deepEqual(r.events[0].payload, {ok: true});
});

test('hub：書いた iPad の画面には返さない（skip）。1 つの画面にだけ渡す（to）', async () => {
  const hub = createPadHub();
  await hub.poll('d1', C1, 0, 0);
  await hub.poll('d1', C2, 0, 0);
  hub.push('annotations.changed', {materialId: ULID}, {pad: true, client: C1, frame: 'frame-left'});
  hub.toFrame(C1, 'frame-scan', 'scan.photo', {id: 'x'});
  const a = await hub.poll('d1', C1, 0, 0);
  assert.deepEqual(
    a.events.map((e) => [e.ch, e.skip ?? null, e.to ?? null]),
    [
      ['annotations.changed', 'frame-left', null],
      ['scan.photo', null, 'frame-scan']
    ]
  );
  const b = await hub.poll('d1', C2, 0, 0);
  assert.deepEqual(
    b.events.map((e) => [e.ch, e.skip ?? null]),
    [['annotations.changed', null]]
  );
  // パソコンの画面から書いた（except はパソコンの画面）：iPad の画面はどれも受け取る
  hub.push('note.pages', {}, {send() {}});
  assert.equal((await hub.poll('d1', C2, 1, 0)).events[0].skip, undefined);
});

test('hub：あふれたら古いものを捨てて reset。パソコンを開き直した（知らない画面が after > 0 で来た）ときも reset', async () => {
  const hub = createPadHub({cap: 3});
  await hub.poll('d1', C1, 0, 0);
  for (let i = 0; i < 5; i++) hub.push('state.changed', {i});
  const r = await hub.poll('d1', C1, 0, 0);
  assert.equal(r.reset, true);
  assert.deepEqual(
    r.events.map((e) => e.payload.i),
    [2, 3, 4]
  );
  assert.equal((await hub.poll('d1', C1, r.last, 0)).reset, false);
  const fresh = await hub.poll('d1', C2, 40, 0);
  assert.equal(fresh.reset, true);
  hub.push('state.changed', {});
  assert.equal((await hub.poll('d1', C2, 40, 0)).events[0].seq, 41, '番号は iPad の続きから');
});

test('hub：画面の番号は端末に結び付く。外した端末の待ちは終わる', async () => {
  const hub = createPadHub();
  await hub.poll('d1', C1, 0, 0);
  await assert.rejects(hub.poll('d2', C1, 0, 0), /画面の番号/);
  const waiting = hub.poll('d1', C1, 0, 5000);
  setTimeout(() => hub.drop('d1'), 10);
  const t0 = Date.now();
  await waiting;
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(hub.size, 0);
});

// ---- 窓口 ----
function padWith(rows = {}, ctx = {}) {
  const calls = [];
  const hub = createPadHub();
  const handlers = new Map([
    ['state.get', async () => ({courses: []})],
    ['annotation.save', async (arg, e) => (calls.push(['save', arg, e]), {annotation: {id: ULID}})],
    ['boom', async () => Promise.reject(new Error('だめでした'))],
    ['folder.create', async (arg) => (calls.push(['folder', arg]), {courseId: ULID})],
    ['quiet', async () => undefined]
  ]);
  const pad = createPadApi({handlers, ctx, repo: fakeRepo(rows), hub});
  return {pad, calls, hub};
}

test('窓口：パソコンの画面の窓口をそのまま呼ぶ。iPad の画面をパソコンの画面（senderFrame）に見立てる', async () => {
  const {pad, calls, hub} = padWith();
  assert.deepEqual(await pad.call({ch: 'state.get', arg: {}, client: C1, frame: 'frame-top1'}), {r: {courses: []}});
  await pad.call({ch: 'annotation.save', arg: {materialId: ULID}, client: C1, frame: 'frame-top1'});
  const [, arg, e] = calls[0];
  assert.deepEqual(arg, {materialId: ULID});
  assert.equal(e.senderFrame.pad, true);
  assert.equal(e.senderFrame.client, C1);
  // send はその画面にだけ渡す（アナログノートの写真）
  await hub.poll('d1', C1, 0, 0);
  e.senderFrame.send('scan.photo', {id: 1});
  assert.equal((await hub.poll('d1', C1, 0, 0)).events[0].to, 'frame-top1');
  // 答えがない窓口は null
  assert.deepEqual(await pad.call({ch: 'quiet', client: C1, frame: 'frame-top1'}), {r: null});
});

test('窓口：失敗はパソコンの画面と同じ {error}。知らない窓口・画面の番号の不正も {error}', async () => {
  const {pad} = padWith();
  assert.deepEqual(await pad.call({ch: 'boom', client: C1, frame: 'frame-top1'}), {r: {error: 'だめでした'}});
  assert.match((await pad.call({ch: 'nope', client: C1, frame: 'frame-top1'})).r.error, /窓口がありません/);
  assert.match((await pad.call({ch: 'state.get', client: 'x', frame: 'frame-top1'})).r.error, /画面の番号/);
});

test('窓口：パソコンのフォルダ・窓を開くもの、スマホ・iPad の設定は断る。パソコンのフォルダの登録も断る', async () => {
  const {pad, calls} = padWith();
  for (const ch of Object.keys(PAD_DENY))
    assert.equal((await pad.call({ch, client: C1, frame: 'frame-top1'})).r.error, PAD_DENY[ch]);
  for (const ch of PAD_LOCAL) assert.ok((await pad.call({ch, client: C1, frame: 'frame-top1'})).r.error);
  assert.match(
    (await pad.call({ch: 'folder.create', arg: {mode: 'link'}, client: C1, frame: 'frame-top1'})).r.error,
    /パソコンの画面/
  );
  assert.deepEqual(
    (await pad.call({ch: 'folder.create', arg: {mode: 'new', name: 'x'}, client: C1, frame: 'frame-top1'})).r,
    {courseId: ULID}
  );
  assert.equal(calls.length, 1);
});

test('窓口：資料の中身（iPad で開く）。開ける種類・あるファイルだけ。開いた日を残す', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dn-pad-'));
  const file = path.join(dir, '第1回.docx');
  writeFileSync(file, 'hello');
  const rows = {
    [ULID]: {id: ULID, path: file, status: 'ok', mime: 'application/msword'},
    '01JABCDEFGHJKMNPQRSTVWXYZ1': {id: '01JABCDEFGHJKMNPQRSTVWXYZ1', path: path.join(dir, 'a.exe'), status: 'ok'}
  };
  const {pad} = padWith(rows);
  const {r} = await pad.call({ch: 'material.data', arg: {materialId: ULID}, client: C1, frame: 'frame-top1'});
  assert.equal(r.name, '第1回.docx');
  assert.equal(Buffer.from(r.bytes).toString(), 'hello');
  assert.ok(rows[ULID].read_at);
  assert.match(
    (
      await pad.call({
        ch: 'material.data',
        arg: {materialId: '01JABCDEFGHJKMNPQRSTVWXYZ1'},
        client: C1,
        frame: 'f1234567'
      })
    ).r.error,
    /開きません/
  );
});

test('窓口：書き出し・学年暦・バックアップは、パソコンの側の関数（ctx）へ', async () => {
  const seen = [];
  const {pad} = padWith(
    {},
    {
      pdfExportData: async (a) => (seen.push(['pdf', a]), {ok: true, name: 'a_注釈.pdf', bytes: new Uint8Array([1])}),
      readCalendarData: async (a) => (seen.push(['cal', a]), {ok: true}),
      backupExportData: async () => (seen.push(['bx']), {ok: true}),
      backupImportData: async (a) => (seen.push(['bi', a]), {ok: true})
    }
  );
  for (const ch of PAD_EXTRA.filter(
    (c) => !['material.data', 'pdf.markStale', 'pad.touchLog', 'backup.importData'].includes(c)
  ))
    assert.equal((await pad.call({ch, arg: {x: 1}, client: C1, frame: 'frame-top1'})).r.ok, true);
  // バックアップの読み込み（データベースを丸ごと入れ替える）は、パソコンにつないだ iPad からは受けない
  assert.match(
    (await pad.call({ch: 'backup.importData', arg: {x: 1}, client: C1, frame: 'frame-top1'})).r.error,
    /パソコンの画面で/
  );
  assert.deepEqual(
    seen.map((s) => s[0]),
    ['pdf', 'cal', 'bx']
  );
  // パソコンの側がまだ用意できていない
  const {pad: early} = padWith();
  assert.match((await early.call({ch: 'pdf.exportData', client: C1, frame: 'frame-top1'})).r.error, /準備/);
});

test('窓口の一覧：断る・iPad で受ける窓口は、パソコンの画面の窓口（preload の INVOKE）にある。iPad だけの窓口はパソコンの側にある', () => {
  const preload = readFileSync(new URL('../src/preload/preload.js', import.meta.url), 'utf8');
  const invoke = preload.slice(preload.indexOf('INVOKE'), preload.indexOf('ON ='));
  const allowed = new Set([...invoke.matchAll(/'([a-zA-Z.]+)'/g)].map((m) => m[1]));
  for (const ch of [...Object.keys(PAD_DENY), ...PAD_LOCAL]) assert.ok(allowed.has(ch), ch);
  const ipcDir = new URL('../src/main/ipc/', import.meta.url);
  const ipc = readdirSync(ipcDir)
    .map((f) => readFileSync(new URL(f, ipcDir), 'utf8'))
    .join('\n');
  for (const fn of ['pdfExportData', 'readCalendarData', 'backupExportData', 'backupImportData'])
    assert.match(ipc, new RegExp(`ctx\\.${fn} = `), fn);
});

// ---- 配るページ ----
test('変わった知らせ：iPad で変えたらほかの画面へ（書いた画面には返さない）。読むだけ・書き込みのたびのものは知らせない', async () => {
  const {pad, hub} = padWith();
  await hub.poll('d1', C1, 0, 0);
  await pad.call({ch: 'folder.create', arg: {mode: 'new', name: 'x'}, client: C1, frame: 'frame-top1'});
  await pad.call({ch: 'state.get', client: C1, frame: 'frame-top1'});
  await pad.call({ch: 'annotation.save', arg: {}, client: C1, frame: 'frame-top1'});
  const r = await hub.poll('d1', C1, 0, 0);
  assert.deepEqual(
    r.events.map((e) => [e.ch, e.skip]),
    [['state.changed', 'frame-top1']]
  );
});

test('PAD_QUIET：名前はパソコンの画面の窓口か iPad だけの窓口（書き間違いがない）', () => {
  const preload = readFileSync(new URL('../src/preload/preload.js', import.meta.url), 'utf8');
  const invoke = preload.slice(preload.indexOf('INVOKE'), preload.indexOf('ON ='));
  const allowed = new Set([...[...invoke.matchAll(/'([a-zA-Z.]+)'/g)].map((m) => m[1]), ...PAD_EXTRA]);
  for (const ch of PAD_QUIET) assert.ok(allowed.has(ch), ch);
});

test('窓口：iPad の書き込みは、ファイルへの上書きをパソコンで次に開いたときに回す（pdf.stale）', async () => {
  const rows = {[ULID]: {id: ULID, name: '第1回.pdf', path: '/x/第1回.pdf', status: 'ok'}};
  const repo = fakeRepo(rows);
  const pad = createPadApi({handlers: new Map(), ctx: {}, repo, hub: createPadHub()});
  const r = await pad.call({ch: 'pdf.markStale', arg: {materialId: ULID}, client: C1, frame: 'frame-top1'});
  assert.deepEqual(r.r, {ok: true, changed: false, name: '第1回.pdf'});
  await pad.call({ch: 'pdf.markStale', arg: {materialId: ULID}, client: C1, frame: 'frame-top1'});
  assert.deepEqual(repo.getSetting('pdf.stale', []), [ULID]);
});

test('触れた面の大きさの記録（pad.touchLog）：ログに残すだけ。数でないものは 0、200 件まで', async () => {
  const lines = [];
  const pad = createPadApi({
    handlers: new Map(),
    ctx: {},
    repo: fakeRepo({}),
    hub: createPadHub(),
    log: (m) => lines.push(m)
  });
  const r = await pad.call({
    ch: 'pad.touchLog',
    arg: {sizes: [24.4, 'x', 130], palm: 1},
    client: C1,
    frame: 'frame-top1'
  });
  assert.deepEqual(r.r, {ok: true});
  assert.deepEqual(lines, ['pad touch: 触れた面の大きさ 24,0,130（手のひら 1 件・ペンとして届いた 0 回）']);
  await pad.call({ch: 'pad.touchLog', arg: {sizes: []}, client: C1, frame: 'frame-top1'});
  assert.equal(lines.length, 1); // 空なら残さない
});

test('手のひらの見分け（触れた面の大きさ）：長いほうで見る。値がなければ 0', () => {
  assert.equal(contactSize({width: 120, height: 40}), 120);
  assert.equal(contactSize({width: 1, height: 1}), 1);
  assert.equal(contactSize({}), 0);
  assert.ok(PALM_SIZE > 60, '指（およそ 1〜2cm）を手のひらと取り違えない');
});
