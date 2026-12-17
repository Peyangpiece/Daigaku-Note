import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, readFile, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/main/db/db.js';
import {Repo} from '../src/main/db/repo.js';
import {addRound, cleanLabel, newTermId, removeRound, saveTerm, syncRoundDates} from '../src/main/terms.js';

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'dn-terms-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const {db} = await openDatabase(':memory:');
  return {root, repo: new Repo(db)};
}
const fall = {year: 2026, label: '秋学期', start: '2026-10-01', end: '2027-03-31', rounds: 15, holidays: []};

test('学期名を変えても同じ学期のまま：秋学期を前期にでき、授業はその学期に付いたまま', async (t) => {
  const {root, repo} = await setup(t);
  const a = await saveTerm({repo, rootDir: root}, fall);
  assert.equal(a.id, '2026-fall');
  const course = repo.createCourse({term_id: a.id, name: '管理会計', folder_name: '管理会計'});
  const b = await saveTerm({repo, rootDir: root}, {...fall, id: a.id, label: '前期'});
  assert.equal(b.id, '2026-fall', 'id は変えない');
  assert.equal(b.label, '前期');
  assert.equal(b.folder, '2026_前期');
  assert.equal(repo.listTerms().length, 1, '別の学期を増やさない');
  assert.equal(repo.get('course', course.id).term_id, '2026-fall');
  assert.equal(b.start_date, '2026-10-01', '日付は入れたまま（学期名で勝手に変えない）');
});

test('学期名は自由に入れられる（候補にない名前も）。空・長すぎは断る', async (t) => {
  const {root, repo} = await setup(t);
  const a = await saveTerm({repo, rootDir: root}, {...fall, label: '  1学期 '});
  assert.equal(a.label, '1学期');
  assert.equal(a.id, '2026-year');
  const b = await saveTerm({repo, rootDir: root}, {...fall, id: a.id, label: 'Fall Semester'});
  assert.equal(b.label, 'Fall Semester');
  assert.throws(() => cleanLabel('  '), /入れて/);
  assert.throws(() => cleanLabel('あ'.repeat(21)), /20 文字/);
});

test('学期名を変えると、パソコンの学期フォルダの名前と、中の資料・自分のフォルダの記録も変わる', async (t) => {
  const {root, repo} = await setup(t);
  const a = await saveTerm({repo, rootDir: root}, fall);
  const courseDir = path.join(root, '2026_秋学期', '管理会計');
  await mkdir(courseDir, {recursive: true});
  await writeFile(path.join(courseDir, 'a.pdf'), 'pdf');
  const course = repo.createCourse({term_id: a.id, name: '管理会計', folder_name: '管理会計'});
  const own = repo.createCourse({
    term_id: a.id,
    name: 'メモ',
    folder_name: 'メモ',
    kind: 'folder',
    dir: path.join(root, '2026_秋学期', '自分のフォルダ', 'メモ')
  });
  const m = repo.createMaterial({
    course_id: course.id,
    name: 'a.pdf',
    path: path.join(courseDir, 'a.pdf'),
    sha256: 'x',
    size: 3,
    source: 'lms'
  });
  await saveTerm({repo, rootDir: root}, {...fall, id: a.id, label: '後期'});
  assert.ok(await stat(path.join(root, '2026_後期', '管理会計', 'a.pdf')));
  await assert.rejects(stat(path.join(root, '2026_秋学期')));
  assert.equal(repo.get('material', m.id).path, path.join(root, '2026_後期', '管理会計', 'a.pdf'));
  assert.equal(await readFile(repo.get('material', m.id).path, 'utf8'), 'pdf');
  assert.equal(repo.get('course', own.id).dir, path.join(root, '2026_後期', '自分のフォルダ', 'メモ'));
});

test('ほかの学期と同じ年度・学期名には直せない。新しく足すときに同じ名前があれば、その学期を直す', async (t) => {
  const {root, repo} = await setup(t);
  const a = await saveTerm({repo, rootDir: root}, fall);
  const b = await saveTerm(
    {repo, rootDir: root},
    {year: 2027, label: '前期', start: '2027-04-01', end: '2027-09-30', rounds: 15}
  );
  await assert.rejects(
    saveTerm({repo, rootDir: root}, {...fall, id: b.id, year: 2026, label: '秋学期'}),
    /もうあります/
  );
  const again = await saveTerm({repo, rootDir: root}, {...fall, rounds: 14});
  assert.equal(again.id, a.id);
  assert.equal(again.rounds, 14);
  assert.equal(repo.listTerms().length, 2);
  await assert.rejects(saveTerm({repo, rootDir: root}, {...fall, id: 'nope'}), /見つかりません/);
  await assert.rejects(saveTerm({repo, rootDir: root}, {...fall, start: '2027-04-01'}), /終了日/);
});

test('新しい学期の id は年度と学期名からの鍵。使われていれば番号を付ける', () => {
  assert.equal(newTermId(2026, '春学期', new Set()), '2026-spring');
  assert.equal(newTermId(2026, '前期', new Set(['2026-spring'])), '2026-spring-2');
  assert.equal(newTermId(2026, '前期', new Set(['2026-spring', '2026-spring-2'])), '2026-spring-3');
});

test('授業・フォルダのない学期だけ消せる。最後の 1 つは消さない', async (t) => {
  const {removeTerm} = await import('../src/main/terms.js');
  const {root, repo} = await setup(t);
  const a = await saveTerm({repo, rootDir: root}, fall);
  assert.throws(() => removeTerm(repo, a.id), /最後/);
  const b = await saveTerm({repo, rootDir: root}, {...fall, label: '前期', start: '2026-04-01', end: '2026-09-30'});
  repo.createCourse({term_id: b.id, name: '会計', folder_name: '会計'});
  assert.throws(() => removeTerm(repo, b.id), /1 件/);
  removeTerm(repo, a.id);
  assert.deepEqual(
    repo.listTerms().map((x) => x.id),
    [b.id]
  );
  assert.throws(() => removeTerm(repo, 'nope'), /見つかりません/);
});

test('学期フォルダの移し先がもうあれば中身を合わせる。空のフォルダが残っていても名前を変えられる', async (t) => {
  const {moveDir} = await import('../src/main/terms.js');
  const {root, repo} = await setup(t);
  const a = await saveTerm({repo, rootDir: root}, fall);
  await mkdir(path.join(root, '2026_秋学期', '会計'), {recursive: true});
  await writeFile(path.join(root, '2026_秋学期', '会計', 'a.pdf'), 'a');
  await mkdir(path.join(root, '2026_前期', '自分のフォルダ'), {recursive: true}); // 前の不具合で残った空のフォルダ
  await saveTerm({repo, rootDir: root}, {...fall, id: a.id, label: '前期'});
  assert.equal(await readFile(path.join(root, '2026_前期', '会計', 'a.pdf'), 'utf8'), 'a');
  await assert.rejects(stat(path.join(root, '2026_秋学期')));
  // 同じ名前のファイルがあれば止める（上書きしない）
  await mkdir(path.join(root, 'x', 'c'), {recursive: true});
  await writeFile(path.join(root, 'x', 'c', 'f.txt'), '1');
  await mkdir(path.join(root, 'y', 'c'), {recursive: true});
  await writeFile(path.join(root, 'y', 'c', 'f.txt'), '2');
  await assert.rejects(moveDir(path.join(root, 'x'), path.join(root, 'y')), /同じ名前/);
  assert.equal(await readFile(path.join(root, 'y', 'c', 'f.txt'), 'utf8'), '2');
});

test('仮の学期をまとめるとき、授業とパソコンのフォルダ・資料の記録も新しい学期へ移す', async (t) => {
  const {mergeAutoTerms} = await import('../src/main/terms.js');
  const {autoTerm} = await import('../src/shared/term.js');
  const {root, repo} = await setup(t);
  const auto = repo.upsertTerm(autoTerm('2026-10-22')); // 2026_秋学期
  const dir = path.join(root, auto.folder, '会計');
  await mkdir(dir, {recursive: true});
  await writeFile(path.join(dir, 'a.pdf'), 'a');
  const c = repo.createCourse({term_id: auto.id, name: '会計', folder_name: '会計'});
  const m = repo.createMaterial({
    course_id: c.id,
    name: 'a.pdf',
    path: path.join(dir, 'a.pdf'),
    sha256: 'x',
    size: 1,
    source: 'lms'
  });
  const row = await saveTerm(
    {repo, rootDir: root},
    {year: 2026, label: '後期', start: '2026-09-21', end: '2027-02-10', rounds: 15}
  );
  assert.notEqual(row.id, auto.id);
  await mergeAutoTerms({repo, rootDir: root}, row);
  assert.deepEqual(
    repo.listTerms().map((x) => x.id),
    [row.id]
  );
  assert.equal(repo.get('course', c.id).term_id, row.id);
  assert.equal(repo.get('material', m.id).path, path.join(root, '2026_後期', '会計', 'a.pdf'));
  assert.equal(await readFile(repo.get('material', m.id).path, 'utf8'), 'a');
});

test('回の日付を学期の設定にそろえる：前の設定での日付も、学年暦の授業回どおりに直す', async (t) => {
  const {root, repo} = await setup(t);
  const a = await saveTerm({repo, rootDir: root}, {...fall, start: '2026-10-01', end: '2027-03-31'});
  const course = repo.createCourse({
    term_id: a.id,
    name: '経済原論',
    folder_name: '経済原論',
    weekday: '金',
    period: 2
  });
  // 前の版の計算（開始日 10/1・10/30 の休講なし）で入った日付
  const r1 = repo.createRound({course_id: course.id, number: 1, folder_name: '01', date: '2026-10-02'});
  const r5 = repo.createRound({course_id: course.id, number: 5, folder_name: '05', date: '2026-10-30'});
  const r0 = repo.createRound({course_id: course.id, number: 0, folder_name: '00', date: null});
  assert.equal(syncRoundDates(repo), 0, '設定どおりなら変えない');
  const fri = ['2026-09-25', '2026-10-02', '2026-10-09', '2026-10-16', '2026-10-23', '2026-11-06'];
  await saveTerm(
    {repo, rootDir: root},
    {...fall, id: a.id, start: '2026-09-25', end: '2027-03-31', classDates: {金: fri}}
  );
  assert.equal(syncRoundDates(repo, a.id), 2);
  assert.equal(repo.get('round', r1.id).date, '2026-09-25', '第 1 回は学年暦の ① の日');
  assert.equal(repo.get('round', r5.id).date, '2026-10-23', '第 5 回は ⑤ の日（10/30 の休講は飛ばす）');
  assert.equal(repo.get('round', r0.id).date, null, '第 0 回（回のない資料）は変えない');
});

test('付箋（回）を足す：今ある回の次の番号・今日の日付で、回のフォルダも作る。自分のフォルダには足さない', async (t) => {
  const {root, repo} = await setup(t);
  const term = await saveTerm({repo, rootDir: root}, fall);
  const course = repo.createCourse({term_id: term.id, name: '手作りの授業', folder_name: '手作りの授業'});
  repo.createRound({course_id: course.id, number: 1, title: '導入', folder_name: '第01回_導入'});
  const files = {roundDir: (tm, c, r) => path.join(root, tm.folder, c.folder_name, r.folder_name)};
  const r = await addRound({repo, files}, course.id, '  中間のまとめ ', '2026-11-02');
  assert.equal(r.number, 2);
  assert.equal(r.title_user, '中間のまとめ');
  assert.equal(r.folder_name, '第02回_中間のまとめ');
  assert.equal(r.date, '2026-11-02', '今週の付箋として並ぶように今日の日付');
  assert.ok((await stat(path.join(root, term.folder, '手作りの授業', '第02回_中間のまとめ'))).isDirectory());
  const r3 = await addRound({repo, files}, course.id, '', '2026-11-02');
  assert.equal(r3.number, 3);
  assert.equal(r3.title_user, null, '名前なしなら番号だけ');
  assert.equal(r3.folder_name, '第03回');
  const folder = repo.createCourse({term_id: term.id, name: 'ゼミ', folder_name: '@folder-x', kind: 'folder'});
  await assert.rejects(() => addRound({repo, files}, folder.id), /中のフォルダ/);
  await assert.rejects(() => addRound({repo, files}, 'nope'), /見つかりません/);
});

test('自分で足した付箋だけ消せる：中の資料は「振り分け前」へ移し、LMS の回とクイズのある付箋は消さない', async (t) => {
  const {root, repo} = await setup(t);
  const term = await saveTerm({repo, rootDir: root}, fall);
  const course = repo.createCourse({term_id: term.id, name: '手作りの授業', folder_name: '手作りの授業'});
  const lms = repo.createRound({course_id: course.id, number: 1, title: '導入', folder_name: '第01回_導入'});
  const moved = [];
  const files = {
    roundDir: (tm, c, r) => path.join(root, tm.folder, c.folder_name, r.folder_name),
    relocate: async ({material, round}) => {
      moved.push(material.id);
      return repo.updateMaterial(material.id, {round_id: round?.id ?? null});
    }
  };
  const r = await addRound({repo, files}, course.id, 'まとめ', '2026-11-02');
  assert.equal(r.user_made, 1);
  const m = repo.createMaterial({
    course_id: course.id,
    round_id: r.id,
    name: 'a.pdf',
    path: path.join(root, 'a.pdf'),
    sha256: 'x'.repeat(64),
    size: 1,
    source: 'upload',
    status: 'ok'
  });
  await assert.rejects(() => removeRound({repo, files}, lms.id), /LMS の回/);
  const out = await removeRound({repo, files}, r.id);
  assert.equal(out.moved, 1);
  assert.deepEqual(moved, [m.id]);
  assert.equal(repo.get('material', m.id).round_id, null, '振り分け前へ');
  assert.equal(repo.get('round', r.id), null);
  await assert.rejects(
    () => stat(path.join(root, term.folder, '手作りの授業', '第02回_まとめ')),
    /ENOENT/,
    '空の回のフォルダも片付ける'
  );
  const r2 = await addRound({repo, files}, course.id, '', '2026-11-02');
  repo.db
    .prepare(
      "INSERT INTO quiz (id, round_id, title, status, source_json, created_at, updated_at) VALUES ('q1', ?, 't', 'ready', '[]', 'x', 'x')"
    )
    .run(r2.id);
  await assert.rejects(() => removeRound({repo, files}, r2.id), /クイズ/);
});

test('時限の時刻：自分で入れた時刻を残す（正しくない欄は捨てる）。型を選べばその時刻、空なら時刻なし', async (t) => {
  const {root, repo} = await setup(t);
  const a = await saveTerm({repo, rootDir: root}, {...fall, periods: {1: '08:50', 2: '10:35', 3: 'あ', 7: '20:10'}});
  assert.deepEqual(JSON.parse(a.periods_json), {1: '08:50', 2: '10:35', 7: '20:10'});
  const b = await saveTerm({repo, rootDir: root}, {...fall, id: a.id, preset: '90分・9:00開始・休み15分'});
  assert.equal(JSON.parse(b.periods_json)[1], '09:00');
  const c = await saveTerm({repo, rootDir: root}, {...fall, id: a.id, periods: {1: ''}});
  assert.equal(c.periods_json, null);
});

test('時間割の型：授業の曜日・何限まで・終わりの時刻を保存し、入力にないときはいまの値を引き継ぐ', async (t) => {
  const {root, repo} = await setup(t);
  // 新しい学期で決めていなければ空
  const a = await saveTerm({repo, rootDir: root}, fall);
  assert.deepEqual([a.days, a.period_count, a.period_ends_json], [null, null, null]);
  const b = await saveTerm(
    {repo, rootDir: root},
    {...fall, id: a.id, days: 6, periodCount: 6, periods: {1: '09:00'}, periodEnds: {1: '10:30', 2: '12:00'}}
  );
  // 始まりのない時限の終わりは捨てる
  assert.deepEqual([b.days, b.period_count, JSON.parse(b.period_ends_json)], [6, 6, {1: '10:30'}]);
  // 型を選んだときは、終わりの時刻も型から
  const c = await saveTerm({repo, rootDir: root}, {...fall, id: a.id, preset: '105分・9:00開始'});
  assert.deepEqual([c.days, c.period_count, JSON.parse(c.period_ends_json)[1]], [6, 6, '10:45']);
  // 正しくない値は使わず、いまの値のまま
  const d = await saveTerm(
    {repo, rootDir: root},
    {...fall, id: a.id, days: 7, periodCount: 9, preset: '105分・9:00開始'}
  );
  assert.deepEqual([d.days, d.period_count], [6, 6]);
});
