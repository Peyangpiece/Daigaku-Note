// 行ごとの変更を Google ドライブで受け渡す（src/shared/relay.js。docs/SYNC.md §16）：2 台の端末とメモリのドライブで確かめる
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/main/db/db.js';
import {Repo} from '../src/main/db/repo.js';
import {createRelay, parseChangeName} from '../src/shared/relay.js';
import {deriveKeys} from '../src/shared/vault-keys.js';

const keys = deriveKeys(new Uint8Array(32).fill(7));
function memDrive() {
  const files = new Map();
  let n = 0;
  return {
    files,
    list: async () => [...files].map(([id, f]) => ({id, name: f.name, size: f.bytes.length})),
    get: async (id) => files.get(id).bytes,
    put: async (name, bytes, id) => {
      const k = id ?? `id${++n}`;
      files.set(k, {name, bytes});
      return {id: k};
    },
    remove: async (id) => files.delete(id)
  };
}
const term = {
  id: '2026-fall',
  label: '秋学期',
  year: 2026,
  folder: '2026_秋学期',
  start_date: '2026-10-01',
  end_date: '2027-03-31',
  rounds: 15
};
async function device(name, drive, opts = {}) {
  const {db} = await openDatabase(':memory:');
  const disk = new Map(); // この端末の資料の置き場所 → 中身
  let t = 1_700_000_000_000;
  const relay = createRelay({
    db,
    drive,
    keys,
    device: name,
    now: () => (t += 1000),
    readFile: async (m) => disk.get(m.path) ?? null,
    hasFile: async (m) => disk.has(m.path),
    placeFile: async (m, bytes) => disk.set(m.path, bytes),
    localValues: (tbl, row) => (tbl === 'material' ? {path: `/${name}/${row.name}`} : {}),
    ...opts
  });
  return {db, repo: new Repo(db), relay, disk};
}

test('送る・受ける：パソコンで書いたものが iPad に入り、iPad で書いたものがパソコンに入る。送り返さない', async () => {
  const drive = memDrive();
  const pc = await device('pc', drive);
  const pad = await device('ipad', drive);
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  const s1 = await pc.relay.send();
  assert.ok(s1.sent >= 2 && parseChangeName(s1.name).dev === 'pc');
  assert.deepEqual(await pc.relay.send(), {sent: 0}, '送ったものは送り直さない');
  const r1 = await pad.relay.receive();
  assert.equal(r1.files, 1);
  assert.equal(pad.repo.get('course', c.id).name, '管理会計');
  assert.deepEqual(await pad.relay.send(), {sent: 0}, '受けたものは送り返さない');
  assert.equal((await pad.relay.receive()).files, 0, '読んだかたまりは読み直さない');
  pad.repo.update('course', c.id, {color: 4});
  await pad.relay.send();
  await pc.relay.receive();
  assert.equal(pc.repo.get('course', c.id).color, 4);
  assert.equal((await pc.relay.receive()).files, 0, '自分のかたまりは読まない');
});

test('資料：中身もドライブで渡し、受けた端末の置き場所に置く。同じ中身は 1 度だけ置く', async () => {
  const drive = memDrive();
  const pc = await device('pc', drive);
  const pad = await device('ipad', drive);
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  const pdf = new TextEncoder().encode('%PDF-1.7 hello');
  pc.disk.set('/Users/me/a.pdf', pdf);
  const m = pc.repo.createMaterial({
    course_id: c.id,
    name: 'a.pdf',
    path: '/Users/me/a.pdf',
    sha256: 'h1',
    size: pdf.length,
    source: 'lms',
    downloaded_at: '2026-10-01T00:00:00Z'
  });
  await pc.relay.send();
  const blobs = [...drive.files.values()].filter((f) => f.name.startsWith('f-'));
  assert.equal(blobs.length, 1, '資料の中身を置いた');
  assert.ok(!new TextDecoder().decode(blobs[0].bytes).includes('hello'), '暗号化している');
  await pad.relay.receive();
  assert.equal(pad.repo.get('material', m.id).path, '/ipad/a.pdf', 'iPad の置き場所');
  assert.deepEqual(pad.disk.get('/ipad/a.pdf'), pdf);
  // 名前だけ変えた：中身は置き直さない
  pc.repo.updateMaterial(m.id, {name: 'b.pdf'});
  await pc.relay.send();
  assert.equal([...drive.files.values()].filter((f) => f.name.startsWith('f-')).length, 1);
  await pad.relay.receive();
  assert.equal(pad.repo.get('material', m.id).name, 'b.pdf');
});

test('写しから始める：その時点のかたまりは読まない。片付け：30 日より古い自分のかたまりだけ消す', async () => {
  const drive = memDrive();
  const pc = await device('pc', drive);
  pc.repo.upsertTerm(term);
  await pc.relay.send();
  const pad = await device('ipad', drive);
  await pad.relay.startFrom();
  assert.equal((await pad.relay.receive()).files, 0);
  pc.repo.setSetting('term.current', term.id);
  await pc.relay.send();
  assert.equal((await pad.relay.receive()).files, 1, '始めたあとのものは読む');
  let t = Date.now();
  const old = await device('old', drive, {now: () => t});
  old.repo.setSetting('theme', 'dark');
  await old.relay.send();
  assert.equal(await old.relay.cleanup(), 0);
  t += 31 * 24 * 3600 * 1000;
  assert.equal(await old.relay.cleanup(), 1);
  assert.ok(
    [...drive.files.values()].some((f) => f.name.startsWith('c-pc-')),
    'ほかの端末のものは消さない'
  );
});

test('写しから始める：写しのあとで送られたかたまりと、写しを作った端末が読んでいなかった端末のものは読む（v0.32.8）', async () => {
  const drive = memDrive();
  const pc = await device('pc', drive);
  const mac = await device('mac', drive);
  pc.repo.upsertTerm(term);
  await pc.relay.send(); // 写しに入る
  const sent = pc.db.prepare("SELECT v FROM sync_meta WHERE k = 'sent'").get().v;
  mac.repo.setSetting('theme', 'dark');
  await mac.relay.send(); // pc はまだ読んでいない → 写しに入っていない
  pc.repo.setSetting('term.current', term.id);
  await pc.relay.send(); // 写しのあと
  // pc の写しを読み込んだ iPad（データベースの端末の番号・送ったところは pc のもの）
  const {db} = await openDatabase(':memory:');
  db.prepare("INSERT INTO sync_meta (k, v) VALUES ('device', 'pc'), ('sent', ?)").run(sent);
  const relay = createRelay({db, drive, keys, device: 'ipad'});
  await relay.startFrom();
  const r = await relay.receive();
  assert.equal(r.files, 2, `写しのあとの pc の 1 つと mac の 1 つ：${r.files}`);
  assert.equal(db.prepare("SELECT v FROM sync_meta WHERE k = 'device'").get().v, 'ipad');
});

test('受ける：かたまりを取れなかった（通信の失敗）ときは読んだ所を進めず、次に読む（v0.32.8）', async () => {
  const drive = memDrive();
  const pc = await device('pc', drive);
  pc.repo.upsertTerm(term);
  await pc.relay.send();
  pc.repo.setSetting('term.current', term.id);
  await pc.relay.send();
  const flaky = {...drive, get: async () => Promise.reject(new Error('network'))};
  const pad = await device('ipad', flaky);
  assert.equal((await pad.relay.receive()).files, 0);
  // 同じデータベースで、取れるようになってから受ける
  const relay = createRelay({db: pad.db, drive, keys, device: 'ipad'});
  assert.equal((await relay.receive()).files, 2, '取れなかったかたまりも、あとの分も読む');
});

test('資料の中身を置けなかったら「待ち」に覚え、次に受けるときに置き直す（v0.32.9）', async () => {
  const drive = memDrive();
  const pc = await device('pc', drive);
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  const pdf = new TextEncoder().encode('%PDF-1.7 hello');
  pc.disk.set('/Users/me/a.pdf', pdf);
  const m = pc.repo.createMaterial({
    course_id: c.id,
    name: 'a.pdf',
    path: '/Users/me/a.pdf',
    sha256: 'h1',
    size: pdf.length,
    source: 'lms',
    downloaded_at: '2026-10-01T00:00:00Z'
  });
  await pc.relay.send();
  let fail = true;
  const pad = await device('ipad', drive, {
    placeFile: async (row, bytes) => {
      if (fail) throw new Error('置けない');
      pad.disk.set(row.path, bytes);
    }
  });
  await pad.relay.receive();
  const pending = () => pad.db.prepare('SELECT v FROM sync_meta WHERE k = ?').get(`pending:${m.id}`)?.v ?? null;
  assert.ok(pending(), '待ちに覚えた');
  fail = false;
  await pad.relay.receive();
  assert.equal(pending(), null, '置けたら待ちから外す');
  assert.deepEqual(pad.disk.get('/ipad/a.pdf'), pdf);
});

test('資料の中身がほかの端末で変わった：受けた端末にもうあっても、取り直して置き換える。同じ中身なら取らない（v0.32.11）', async () => {
  const drive = memDrive();
  const pc = await device('pc', drive);
  const placed = [];
  const pad = await device('ipad', drive, {
    placeFile: async (m, bytes, opts) => {
      placed.push(opts?.replace ?? false);
      pad.disk.set(m.path, bytes);
    }
  });
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  const v1 = new TextEncoder().encode('%PDF-1.7 v1');
  pc.disk.set('/Users/me/a.pdf', v1);
  const m = pc.repo.createMaterial({
    course_id: c.id,
    name: 'a.pdf',
    path: '/Users/me/a.pdf',
    sha256: 'h1',
    size: v1.length,
    source: 'lms',
    downloaded_at: '2026-10-01T00:00:00Z'
  });
  await pc.relay.send();
  await pad.relay.receive();
  assert.deepEqual(placed, [false]);
  // 名前だけ変えた：中身は同じなので取らない
  pc.repo.updateMaterial(m.id, {name: 'a2.pdf'});
  await pc.relay.send();
  await pad.relay.receive();
  assert.deepEqual(placed, [false], '同じ中身は取り直さない');
  // ほかのアプリで直した PDF：中身が変わった
  const v2 = new TextEncoder().encode('%PDF-1.7 v2 changed');
  pc.disk.set('/Users/me/a.pdf', v2);
  pc.repo.updateMaterial(m.id, {sha256: 'h2', size: v2.length});
  await pc.relay.send();
  await pad.relay.receive();
  assert.deepEqual(placed, [false, true], '置き換えとして置く');
  assert.deepEqual(pad.disk.get(pad.repo.get('material', m.id).path), v2);
});
