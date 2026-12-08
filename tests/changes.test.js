// 行ごとの変更をそろえる（src/shared/changes.js・migrations/0016。docs/SYNC.md §16）：2 台の端末のデータベースで確かめる
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/main/db/db.js';
import {Repo} from '../src/main/db/repo.js';
import {
  SYNC_TABLES,
  apply,
  collect,
  deviceId,
  prune,
  relParts,
  removedNoteFiles,
  renameNoteFiles,
  replayParked
} from '../src/shared/changes.js';

/** 変更の記録の最後の番号（当てた変更を記録していないか確かめる） */
const lastSeq = (db) => db.prepare('SELECT MAX(seq) AS s FROM change_log').get()?.s ?? 0;

/**
 * 時計を 1 刻み進める。変更の時刻はデータベースの時計（strftime('now')）で、Windows はおよそ 15.6 ms ごとにしか進まない。
 * 刻みの中で 2 つの端末が書くと時刻が同じになり、端末の番号の大きいほうが残る（テストの順と違う結果になる）
 */
const tick = () => new Promise((r) => setTimeout(r, 20));

async function device(name) {
  const {db} = await openDatabase(':memory:');
  deviceId(db, () => name);
  return {db, repo: new Repo(db)};
}
/** a の変更を b へ（集めて当てる）。戻り：当てた結果 */
const sendTo = (a, b, since = 0, opts) => apply(b.db, collect(a.db, since).changes, opts);
const term = {
  id: '2026-fall',
  label: '秋学期',
  year: 2026,
  folder: '2026_秋学期',
  start_date: '2026-10-01',
  end_date: '2027-03-31',
  rounds: 15
};

test('変更の記録：書いた・消した行を集める。同じ行は最後の 1 つ、この端末だけの設定は送らない', async () => {
  const pc = await device('pc');
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  pc.repo.update('course', c.id, {color: 3});
  pc.repo.setSetting('term.current', term.id);
  pc.repo.setSetting('storage.root', '/Users/me/パレットノート');
  const {changes, upto} = collect(pc.db);
  assert.equal(upto, lastSeq(pc.db));
  const course = changes.filter((x) => x.t === 'course');
  assert.equal(course.length, 1, '同じ行は 1 つ');
  assert.equal(course[0].row.color, 3, '今の中身');
  assert.equal(course[0].dev, 'pc');
  assert.ok(changes.some((x) => x.t === 'settings' && x.k === 'term.current'));
  assert.ok(!changes.some((x) => x.t === 'settings' && x.k === 'storage.root'), 'この端末だけの設定は送らない');
  assert.ok(changes.findIndex((x) => x.t === 'term') < changes.findIndex((x) => x.t === 'course'), '親が先');
  // 送ったら消せる。そのあとは何も集めない
  prune(pc.db, upto);
  assert.deepEqual(collect(pc.db, upto).changes, []);
  pc.db.prepare('DELETE FROM course WHERE id = ?').run(c.id);
  const del = collect(pc.db, upto).changes;
  assert.deepEqual(
    del.map((x) => [x.t, x.k, x.op]),
    [['course', c.id, 'd']]
  );
});

test('当てる：ほかの端末の行が入り、当てた変更は記録しない（送り返さない）', async () => {
  const pc = await device('pc');
  const pad = await device('ipad');
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  const r = pc.repo.createRound({course_id: c.id, number: 3, title: '原価企画', folder_name: '第03回'});
  const before = lastSeq(pad.db);
  const res = sendTo(pc, pad);
  assert.deepEqual(res.conflicts, []);
  assert.equal(pad.repo.get('round', r.id).title, '原価企画');
  assert.equal(lastSeq(pad.db), before, '当てたものは記録しない');
  // iPad で書いたものはパソコンへ（パソコンが書いた時刻より後に）
  await tick();
  pad.repo.update('round', r.id, {title_user: 'iPad で直した'});
  sendTo(pad, pc);
  assert.equal(pc.repo.get('round', r.id).title_user, 'iPad で直した');
});

test('同じ行を両方で変えた：時刻の新しいほうを残す（古い変更は当てない）', async () => {
  const pc = await device('pc');
  const pad = await device('ipad');
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  sendTo(pc, pad);
  const s1 = lastSeq(pc.db);
  const s2 = lastSeq(pad.db);
  pc.repo.update('course', c.id, {color: 2});
  await tick();
  pad.repo.update('course', c.id, {color: 5}); // あとから iPad で
  const toPad = sendTo(pc, pad, s1);
  assert.equal(toPad.skipped, 1, 'パソコンの変更のほうが古い');
  assert.equal(pad.repo.get('course', c.id).color, 5);
  sendTo(pad, pc, s2);
  assert.equal(pc.repo.get('course', c.id).color, 5, '両方とも新しいほうにそろう');
});

test('消したもの：ほかの端末からも消える。消したあとに古い書き込みが届いても戻らない', async () => {
  const pc = await device('pc');
  const pad = await device('ipad');
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  const a = pc.repo.saveAnnotation('h1', null, {page: 1, kind: 'text', rect_json: '{}', body: 'メモ'});
  sendTo(pc, pad);
  const old = collect(pc.db).changes; // 書いたときの変更（古い）
  await tick();
  const s = lastSeq(pad.db);
  pad.repo.removeAnnotation('h1', a.id);
  sendTo(pad, pc, s);
  assert.equal(pc.repo.get('annotation', a.id), null);
  assert.equal(
    apply(
      pc.db,
      old.filter((x) => x.t === 'annotation')
    ).applied,
    0,
    '古い書き込みでは戻らない'
  );
  assert.equal(pc.repo.get('annotation', a.id), null);
  assert.ok(pc.repo.get('course', c.id));
});

test('端末ごとの列：資料の置き場所は送らず、新しく入れるときはこの端末の値。重なる行はこの端末のものを残す', async () => {
  const pc = await device('pc');
  const pad = await device('ipad');
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  const m = pc.repo.createMaterial({
    course_id: c.id,
    name: 'a.pdf',
    path: '/Users/me/パレットノート/a.pdf',
    sha256: 'h1',
    size: 10,
    source: 'lms',
    downloaded_at: '2026-10-01T00:00:00Z'
  });
  const {changes} = collect(pc.db);
  assert.equal(changes.find((x) => x.t === 'material').row.path, undefined, '置き場所は送らない');
  apply(pad.db, changes, {localValues: (t, row) => (t === 'material' ? {path: `/app/${row.name}`} : {})});
  assert.equal(pad.repo.get('material', m.id).path, '/app/a.pdf');
  // 名前を変えても、iPad の置き場所はそのまま
  const s = lastSeq(pc.db);
  pc.repo.updateMaterial(m.id, {name: 'b.pdf'});
  sendTo(pc, pad, s);
  assert.deepEqual([pad.repo.get('material', m.id).name, pad.repo.get('material', m.id).path], ['b.pdf', '/app/a.pdf']);
  // 両方で同じフォルダを別々に作った（重なり）：当てずに、この端末のものを残す
  pad.repo.createCourse({term_id: term.id, name: '統計', folder_name: '統計'});
  const s2 = lastSeq(pc.db);
  pc.repo.createCourse({term_id: term.id, name: '統計（パソコン）', folder_name: '統計'});
  const res = sendTo(pc, pad, s2);
  assert.equal(res.conflicts.length, 1);
  assert.equal(pad.db.prepare("SELECT name FROM course WHERE folder_name = '統計'").get().name, '統計');
});

test('同じ端末で続けて書いた変更は、時刻が同じでも当てる（時計の刻みが粗い Windows）。ほかの端末とは番号で決める', async () => {
  const pad = await device('ipad');
  const at = '2026-12-01T00:00:00.000Z';
  const row = (name) => ({
    id: 'T1',
    label: name,
    year: 2026,
    folder: 'f',
    start_date: '2026-10-01',
    end_date: '2027-03-31',
    rounds: 15,
    source: 'user'
  });
  apply(pad.db, [{t: 'term', k: 'T1', op: 'u', at, dev: 'pc', row: row('前期')}]);
  apply(pad.db, [{t: 'term', k: 'T1', op: 'u', at, dev: 'pc', row: row('後期')}]);
  assert.equal(pad.repo.get('term', 'T1').label, '後期', '同じ端末の後の変更');
  apply(pad.db, [{t: 'term', k: 'T1', op: 'u', at, dev: 'a-older', row: row('古い端末')}]);
  assert.equal(pad.repo.get('term', 'T1').label, '後期', '番号の小さい端末の同じ時刻の変更は当てない');
  apply(pad.db, [{t: 'term', k: 'T1', op: 'u', at, dev: 'z-newer', row: row('新しい端末')}]);
  assert.equal(pad.repo.get('term', 'T1').label, '新しい端末');
});

test('ほかの端末で消したノート：受けた端末の置き場所を返す（ほかの資料が同じ場所を使っていれば返さない。消したのがノートでなければ返さない）', async () => {
  const pc = await device('pc');
  const pad = await device('ipad');
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  const mk = (name, source) =>
    pc.repo.createMaterial({
      course_id: c.id,
      name,
      path: `/pc/${name}`,
      sha256: name,
      size: 1,
      source,
      downloaded_at: '2026-10-01T00:00:00Z'
    });
  const note = mk('ノート.pdf', 'note');
  const pdf = mk('資料.pdf', 'lms');
  apply(pad.db, collect(pc.db).changes, {
    localValues: (t, row) => (t === 'material' ? {path: `/pad/${row.name}`} : {})
  });
  const s = lastSeq(pc.db);
  pc.db.prepare('DELETE FROM material WHERE id IN (?, ?)').run(note.id, pdf.id);
  const r = sendTo(pc, pad, s);
  assert.equal(pad.repo.get('material', note.id), null);
  assert.deepEqual(removedNoteFiles(pad.db, r.touched), ['/pad/ノート.pdf'], 'iPad の置き場所。ノートだけ');
  // 同じ場所をほかの資料が使っている：消さない
  pad.repo.createMaterial({
    course_id: c.id,
    name: 'べつ.pdf',
    path: '/pad/ノート.pdf',
    sha256: 'x',
    size: 1,
    source: 'note',
    downloaded_at: '2026-10-01T00:00:00Z'
  });
  assert.deepEqual(removedNoteFiles(pad.db, r.touched), []);
});

test('自分のフォルダの資料：フォルダの中の場所（rel）を送り、受けた端末は同じ付箋の下に置ける。外へ出る道は捨てる', async () => {
  const pad = await device('ipad');
  const pc = await device('pc');
  pad.repo.upsertTerm(term);
  const c = pad.repo.createCourse({term_id: term.id, name: 'minimarium', folder_name: 'minimarium', kind: 'folder'});
  pad.repo.updateCourse(c.id, {dir: '/app/root/minimarium'});
  const m = pad.repo.createMaterial({
    course_id: c.id,
    name: 'ノート.pdf',
    path: '/app/root/minimarium/新しい付箋/ノート.pdf',
    sha256: 'h',
    size: 1,
    source: 'note',
    downloaded_at: '2026-10-01T00:00:00Z'
  });
  const ch = collect(pad.db).changes.find((x) => x.t === 'material' && x.k === m.id);
  assert.equal(ch.rel, '新しい付箋/ノート.pdf');
  assert.equal(ch.row.path, undefined, '置き場所そのものは送らない');
  const seen = [];
  apply(pc.db, collect(pad.db).changes, {
    localValues: (t, row, change) => (t === 'material' ? (seen.push(change.rel), {path: `/pc/${change.rel}`}) : {})
  });
  assert.deepEqual(seen, ['新しい付箋/ノート.pdf']);
  assert.equal(pc.repo.get('material', m.id).path, '/pc/新しい付箋/ノート.pdf');
  assert.deepEqual(relParts('../../etc/x/./ノート.pdf'), ['etc', 'x', 'ノート.pdf']);
  assert.equal(relParts(''), null);
});

test('ほかの端末で名前を変えたノート：この端末のファイルの名前もそろえる。同じ名前があれば (2)。ノートでない・ファイルがないものはそのまま', async () => {
  const files = new Set(['/pad/f/ノート.pdf', '/pad/f/経営学メモ.pdf', '/pad/f/資料.pdf']);
  const paths = {};
  const io = {
    exists: async (p) => files.has(p),
    list: async (dir) => [...files].filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
    rename: async (a, b) => {
      files.delete(a);
      files.add(b);
    },
    setPath: (id, p) => (paths[id] = p)
  };
  const row = (id, name, path, source = 'note') => ({t: 'material', k: id, op: 'u', row: {id, name, path, source}});
  const n = await renameNoteFiles(
    [
      row('A', '経営学メモ.pdf', '/pad/f/ノート.pdf'), // 名前を変えた（同じ名前がある → (2)）
      row('B', '資料2.pdf', '/pad/f/資料.pdf', 'lms'), // ノートでない
      row('C', '新しい.pdf', '/pad/f/ない.pdf'), // ファイルがない
      row('D', '経営学メモ.pdf', '/pad/f/経営学メモ.pdf') // 名前は同じ
    ],
    io
  );
  assert.equal(n, 1);
  assert.deepEqual(paths, {A: '/pad/f/経営学メモ (2).pdf'});
  assert.ok(files.has('/pad/f/経営学メモ (2).pdf') && !files.has('/pad/f/ノート.pdf'));
  assert.ok(files.has('/pad/f/資料.pdf'), 'ノートでないものは変えない');
});

test('この端末だけの列（資料の置き場所・授業のフォルダ）だけを変えた：変更として記録しない（ほかの端末の新しい変更を古い値で上書きしない。v0.32.10）', async () => {
  const pc = await device('pc');
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  const m = pc.repo.createMaterial({
    course_id: c.id,
    name: 'a.pdf',
    path: '/Users/me/a.pdf',
    sha256: 'h1',
    size: 10,
    source: 'lms',
    downloaded_at: '2026-10-01T00:00:00Z'
  });
  const s = lastSeq(pc.db);
  const clock = pc.db.prepare("SELECT at FROM row_clock WHERE tbl = 'material' AND pk = ?").get(m.id)?.at;
  await tick();
  pc.repo.updateMaterial(m.id, {path: '/Users/me/b.pdf'});
  const before = pc.repo.get('course', c.id).updated_at;
  pc.repo.updateCourse(c.id, {dir: '/Users/me/管理会計'});
  assert.equal(lastSeq(pc.db), s, '記録しない');
  assert.equal(pc.db.prepare("SELECT at FROM row_clock WHERE tbl = 'material' AND pk = ?").get(m.id)?.at, clock);
  assert.equal(pc.repo.get('material', m.id).path, '/Users/me/b.pdf', '値は変わる');
  assert.equal(pc.repo.get('course', c.id).updated_at, before, '更新の時刻も変えない');
  assert.equal(
    pc.db.prepare("SELECT v FROM sync_meta WHERE k = 'applying'").get(),
    undefined,
    '記録を止めたままにしない'
  );
  // ほかの列も一緒に変えたら、いつもどおり記録する
  pc.repo.updateMaterial(m.id, {path: '/Users/me/c.pdf', name: 'c.pdf'});
  assert.ok(lastSeq(pc.db) > s);
});

test('新しい版の端末から届いた、知らない表・列の変更：捨てずに取っておき、版を上げたら当てる（v0.32.11）', async () => {
  const pc = await device('pc');
  const pad = await device('ipad');
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '管理会計', folder_name: '管理会計'});
  apply(pad.db, collect(pc.db).changes);
  const at = '2099-01-01T00:00:00.000Z';
  const fromNew = [
    {
      t: 'course',
      k: c.id,
      op: 'u',
      at,
      dev: 'pc',
      row: {...pc.repo.get('course', c.id), name: '管理会計Ⅱ', emoji: '📘'}
    },
    {t: 'future_note', k: 'f1', op: 'u', at, dev: 'pc', row: {id: 'f1', body: 'あたらしい'}}
  ];
  const r = apply(pad.db, fromNew);
  assert.equal(r.parked, 2, '2 つとも取っておく');
  assert.equal(pad.repo.get('course', c.id).name, '管理会計Ⅱ', '分かる列は当てる');
  assert.deepEqual(replayParked(pad.db), {applied: 0, kept: 2}, '版が古いままなら取っておく');
  // 版を上げた：列と表ができた
  pad.db.exec('ALTER TABLE course ADD COLUMN emoji TEXT');
  pad.db.exec('CREATE TABLE future_note (id TEXT PRIMARY KEY, body TEXT)');
  SYNC_TABLES.future_note = 'id';
  try {
    const s = lastSeq(pad.db);
    assert.deepEqual(replayParked(pad.db), {applied: 2, kept: 0});
    assert.equal(pad.db.prepare('SELECT emoji FROM course WHERE id = ?').get(c.id).emoji, '📘', '残りの列を当てる');
    assert.equal(pad.db.prepare("SELECT body FROM future_note WHERE id = 'f1'").get().body, 'あたらしい');
    assert.equal(lastSeq(pad.db), s, '当てたものは記録しない（送り返さない）');
    assert.deepEqual(replayParked(pad.db), {applied: 0, kept: 0}, '当てたら片付ける');
  } finally {
    delete SYNC_TABLES.future_note;
  }
});

test('取っておいた列の変更：そのあとでこの端末が同じ行を変えていたら、古い値で上書きしない（v0.32.11）', async () => {
  const pc = await device('pc');
  const pad = await device('ipad');
  pc.repo.upsertTerm(term);
  const c = pc.repo.createCourse({term_id: term.id, name: '統計', folder_name: '統計'});
  apply(pad.db, collect(pc.db).changes);
  await tick();
  const old = new Date().toISOString();
  apply(pad.db, [
    {t: 'course', k: c.id, op: 'u', at: old, dev: 'pc', row: {...pc.repo.get('course', c.id), color: 2, tone: 'x'}}
  ]);
  assert.equal(pad.repo.get('course', c.id).color, 2, '分かる列は当てた');
  await tick();
  pad.repo.update('course', c.id, {color: 5});
  pad.db.exec('ALTER TABLE course ADD COLUMN tone TEXT');
  assert.deepEqual(replayParked(pad.db), {applied: 0, kept: 0});
  assert.equal(pad.db.prepare('SELECT tone FROM course WHERE id = ?').get(c.id).tone, null);
  assert.equal(pad.repo.get('course', c.id).color, 5);
});
