// 課題と締め切り（shared/tasks.js・db/repo.js・ipc/tasks.js。SPEC §8.7）
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/main/db/db.js';
import {Repo} from '../src/main/db/repo.js';
import {suggestTasks} from '../src/main/task-suggest.js';
import {
  arrangeTasks,
  cleanTask,
  datesIn,
  dueLabel,
  findDeadlines,
  jstMs,
  notifyId,
  notifyPlan,
  roundIn,
  taskLabel,
  taskTitle
} from '../src/shared/tasks.js';

const at = (s) => new Date(`${s}+09:00`); // 日本の時刻

test('課題の形を直す：名前・日付・時刻・種類。おかしいものは断る', () => {
  assert.deepEqual(cleanTask({title: '  レポート  ', due: '2026-12-20', due_time: '23:59', kind: 'report'}), {
    title: 'レポート',
    due: '2026-12-20',
    due_time: '23:59',
    kind: 'report',
    note: '',
    course_id: null,
    round_id: null
  });
  assert.equal(cleanTask({title: 'a', due: '2026-12-20', due_time: '', kind: 'xx'}).kind, 'other');
  assert.equal(cleanTask({title: 'a', due: '2026-12-20', due_time: ''}).due_time, null);
  assert.throws(() => cleanTask({title: ' ', due: '2026-12-20'}), /名前/);
  assert.throws(() => cleanTask({title: 'a', due: '2026-02-30'}), /日/);
  assert.throws(() => cleanTask({title: 'a', due: '2026-12-20', due_time: '25:00'}), /時刻/);
});

test('日本の時刻：締め切りの日時をミリ秒に', () => {
  assert.equal(jstMs('2026-12-20', '23:59'), Date.parse('2026-12-20T14:59:00Z'));
  assert.equal(jstMs('2027-01-01', '08:00'), Date.parse('2026-12-31T23:00:00Z'));
});

test('並べる：過ぎた・今日・明日・今週・その先。終わったものは別に', () => {
  const now = at('2026-12-14T09:00:00');
  const tasks = [
    {id: 'a', title: 'A', due: '2026-12-15', due_time: null},
    {id: 'b', title: 'B', due: '2026-12-14', due_time: '07:00'},
    {id: 'c', title: 'C', due: '2026-12-14', due_time: null},
    {id: 'd', title: 'D', due: '2026-12-18', due_time: '10:00'},
    {id: 'e', title: 'E', due: '2027-01-30', due_time: null},
    {id: 'f', title: 'F', due: '2026-12-01', due_time: null, done_at: '2026-12-01T00:00:00Z'}
  ];
  const r = arrangeTasks(tasks, now);
  assert.deepEqual(
    r.open.map((t) => [t.id, t.bucket]),
    [
      ['b', 'over'],
      ['c', 'today'],
      ['a', 'tomorrow'],
      ['d', 'week'],
      ['e', 'later']
    ]
  );
  assert.deepEqual(
    r.done.map((t) => t.id),
    ['f']
  );
  assert.equal(dueLabel(tasks[2], now), '今日');
  assert.equal(dueLabel(tasks[0], now), '明日');
  assert.match(dueLabel(tasks[3], now), /12月18日（金）.*あと 4 日/);
  assert.match(dueLabel({due: '2026-12-10', due_time: null}, now), /4 日過ぎ/);
});

test('知らせ：前の日の夜と当日の朝。過ぎたもの・終わったものは知らせない', () => {
  const now = at('2026-12-14T09:00:00');
  const tasks = [
    {id: 'a', title: 'レポート', course_id: 'C1', due: '2026-12-15', due_time: null},
    {id: 'b', title: '小テスト', due: '2026-12-16', due_time: '07:30'}, // 朝より前に締め切り：朝は知らせない
    {id: 'c', title: '過ぎた', due: '2026-12-13', due_time: null},
    {id: 'd', title: '済み', due: '2026-12-20', due_time: null, done_at: '2026-12-14T00:00:00Z'}
  ];
  const plan = notifyPlan(tasks, {now, courseName: (id) => (id === 'C1' ? '管理会計' : '')});
  assert.deepEqual(
    plan.map((n) => [n.key, new Date(n.at).toISOString()]),
    [
      ['a:2026-12-15::eve', '2026-12-14T10:00:00.000Z'],
      ['a:2026-12-15::morning', '2026-12-14T23:00:00.000Z'],
      ['b:2026-12-16:07:30:eve', '2026-12-15T10:00:00.000Z']
    ]
  );
  assert.match(plan[0].title, /明日/);
  assert.match(plan[0].body, /レポート（管理会計）/);
  assert.match(plan[1].title, /今日/);
  // 同じ印からは同じ番号（iPad の知らせの id）。0 より大きい整数
  assert.equal(notifyId('a:1'), notifyId('a:1'));
  assert.notEqual(notifyId('a:1'), notifyId('a:2'));
  assert.ok(Number.isInteger(notifyId('x')) && notifyId('x') > 0 && notifyId('x') < 2 ** 31);
});

test('日付を読む：和文・半角・年あり・時刻。1/2 のような分数は読まない', () => {
  assert.deepEqual(
    datesIn('12月1日 出題、１２月１５日（火）１７：００ 締切', '2026-12-14').map((d) => [d.due, d.due_time]),
    [
      ['2026-12-01', null],
      ['2026-12-15', '17:00']
    ]
  );
  assert.deepEqual(
    datesIn('締切 1/10 午後3時', '2026-12-14').map((d) => [d.due, d.due_time]),
    [['2027-01-10', '15:00']]
  );
  assert.equal(datesIn('2027年2月3日 正午', '2026-12-14')[0].due_time, '12:00');
  assert.deepEqual(datesIn('図1/2を見よ', '2026-12-14'), []);
});

test('資料から締め切りを見つける：言葉のある行と、その次の行', () => {
  const text = `第5回 原価企画
レポート課題：原価企画の事例を調べてまとめる
提出期限：１２月２０日（金）２３：５９
小テストは1/10に実施します（締切 1月10日 正午）
期末試験 2027年1月28日(木) 3限
参考：図1/2を見よ
提出期限
12/25 17時
来週までに読んでおくこと
12月1日に配った資料（もう過ぎた）の締切は11月30日`;
  const r = findDeadlines([{page: 3, text}], {base: '2026-12-14', sha: 'abc'});
  assert.deepEqual(
    r.map((s) => [s.title, s.due, s.due_time, s.kind]),
    [
      ['レポート課題 原価企画の事例を調べてまとめる', '2026-12-20', '23:59', 'report'],
      ['小テスト', '2027-01-10', '12:00', 'quiz'],
      ['期末試験 3限', '2027-01-28', null, 'exam'],
      ['レポート', '2026-12-25', '17:00', 'report']
    ]
  );
  assert.equal(r[0].key, 'abc:3:2026-12-20:レポート課題 原価企画の事例を調べてまとめる');
  assert.equal(r[0].page, 3);
  assert.deepEqual(findDeadlines([{page: 1, text: '12月20日 授業はお休み'}], {base: '2026-12-14'}), []);
});

async function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dn-tasks-'));
  const {db} = await openDatabase(path.join(dir, 'a.sqlite'));
  const repo = new Repo(db);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(
    "INSERT INTO term (id, label, year, folder, start_date, end_date) VALUES ('T', '2026 後期', 2026, '2026後期', '2026-09-20', '2027-02-10')"
  ).run();
  db.prepare(
    `INSERT INTO course (id, term_id, name, folder_name, kind, hidden, created_at, updated_at)
     VALUES ('C1', 'T', '管理会計', '管理会計', 'lms', 0, '2026-11-01', '2026-11-01')`
  ).run();
  db.prepare(
    `INSERT INTO material (id, course_id, round_id, name, path, sha256, size, source, status, downloaded_at)
     VALUES ('01J0000000000000000000000M', 'C1', NULL, '第5回.pdf', '/x/a.pdf', 'h1', 1, 'lms', 'ok', '2026-11-01')`
  ).run();
  return {db, repo};
}

test('課題を足す・直す・済みにする・消す。変えたら同期の記録が残る', async () => {
  const {db, repo} = await setup();
  const t = repo.saveTask(null, cleanTask({title: '期末レポート', due: '2027-01-20', kind: 'report', course_id: 'C1'}));
  assert.equal(t.source, 'manual');
  assert.equal(repo.listTasks().length, 1);
  repo.saveTask(t.id, cleanTask({title: '期末レポート（2000字）', due: '2027-01-21', due_time: '17:00'}));
  assert.equal(repo.listTasks()[0].title, '期末レポート（2000字）');
  assert.ok(repo.setTaskDone(t.id, true).done_at);
  assert.equal(repo.setTaskDone(t.id, false).done_at, null);
  assert.throws(() => repo.setTaskDone('nope', true), /見つかりません/);
  repo.removeTask(t.id);
  assert.equal(repo.listTasks().length, 0);
  const ops = db
    .prepare("SELECT op FROM change_log WHERE tbl = 'task' ORDER BY seq")
    .all()
    .map((r) => r.op);
  assert.equal(ops.join(''), 'uuuud', '足す・直す・済み・戻す・消す');
  assert.equal(ops.at(-1), 'd');
});

test('資料から見つけた候補：足すと出なくなる。無視したものも出ない', async () => {
  const {repo} = await setup();
  const today = '2026-12-14';
  assert.equal(suggestTasks(repo, {today}).unread, true, 'まだ本文を読んでいない');
  repo.saveMaterialText('h1', 'fake', [{page: 2, text: 'レポート課題\n提出期限：1月20日 23:59'}]);
  const r = suggestTasks(repo, {today});
  assert.equal(r.unread, false);
  assert.equal(r.suggestions.length, 1);
  const s = r.suggestions[0];
  assert.deepEqual(
    [s.course, s.material, s.due, s.due_time, s.page],
    ['管理会計', '第5回.pdf', '2027-01-20', '23:59', 2]
  );
  const t = repo.saveTask(null, {
    ...cleanTask(s),
    source: 'material',
    from_key: s.key,
    material_id: s.material_id,
    page: 2
  });
  assert.equal(suggestTasks(repo, {today}).suggestions.length, 0, '足したものは出さない');
  repo.removeTask(t.id);
  assert.equal(suggestTasks(repo, {today}).suggestions.length, 1);
  repo.setSetting('tasks.dismissed', [s.key]);
  assert.equal(suggestTasks(repo, {today}).suggestions.length, 0, '無視したものは出さない');
  assert.equal(suggestTasks(repo, {today, courseId: 'C9'}).suggestions.length, 0);
});

test('パソコンの知らせ：時刻を過ぎたら 1 度だけ。遅れは 6 時間まで。足す前の時刻のものは出さない', async () => {
  const {repo} = await setup();
  const {createTaskNotifier} = await import('../src/main/task-notify.js');
  let clock = at('2026-12-14T10:00:00');
  const shown = [];
  const n = createTaskNotifier({repo, notifier: {show: (x) => shown.push(x)}, now: () => clock});
  const t = repo.saveTask(null, cleanTask({title: 'レポート', due: '2026-12-15', course_id: 'C1'}));
  repo.db.prepare('UPDATE task SET updated_at = ? WHERE id = ?').run('2026-12-14T00:00:00.000Z', t.id);
  assert.equal(n.tick(), 0, 'まだ夜の 7 時より前');
  clock = at('2026-12-14T19:00:30');
  assert.equal(n.tick(), 1);
  assert.deepEqual(shown[0], {title: '締め切りは明日', body: 'レポート（管理会計）', route: '/'});
  assert.equal(n.tick(), 0, '同じ知らせは 2 度出さない');
  // 翌朝は閉じていて、15 時に開いた：朝の知らせ（8 時）は 6 時間より前なので出さない
  clock = at('2026-12-15T15:00:00');
  assert.equal(n.tick(), 0);
  // 夜 8 時に「明日まで」の課題を入れた：夜の知らせ（7 時）は足す前なので出さない。翌朝は出す
  clock = at('2026-12-15T20:00:00');
  const u = repo.saveTask(null, cleanTask({title: '小テスト', due: '2026-12-16', due_time: '10:00', kind: 'quiz'}));
  repo.db.prepare('UPDATE task SET updated_at = ? WHERE id = ?').run(clock.toISOString(), u.id);
  assert.equal(n.tick(), 0);
  clock = at('2026-12-16T08:01:00');
  assert.equal(n.tick(), 1);
  assert.equal(shown.at(-1).title, '締め切りは今日 10:00');
  // 済みにしたものは知らせない
  repo.setTaskDone(t.id, true);
  assert.deepEqual(repo.getSetting('scheduler.taskNotified', []).length, 2);
});

test('候補の名前：授業名・回・短い課題の名前。表の行・URL・済んだこと・始まりの日は拾わない', () => {
  const base = '2026-12-14';
  const text = [
    '提出先：ディレクトリ第11回のレポート機能に作成したPPTファイルを添付して提出してください。 提出期限：次回授業の前日（12/21）24:00までです。',
    '＊自動的に提出場所は消え、この締切後は一切対応できない。 ＊提出可能日は12/15(火)からとする。',
    '1 A社 メーカー 1 ES待ち 10月11日(日) https://www.yahoo.co.jp/ 01月08日(金) 提出 01月05日(火) 01月25日(月)',
    '19 S社 生保 2 ES提出済み 10月26日(月) 01月15日(金) 対面 完了',
    '小テストは 1/8 までに受けること'
  ].join('\n');
  const r = findDeadlines([{page: 10, text}], {base, sha: 's'});
  assert.deepEqual(
    r.map((x) => [x.label, x.round, x.due, x.due_time]),
    [
      ['レポート', 11, '2026-12-21', '23:59'],
      ['小テスト', null, '2027-01-08', null]
    ]
  );
  assert.equal(r[0].key, `s:10:2026-12-21:${r[0].title}`, 'key は前と同じ作り方（無視した候補を出し直さない）');
  assert.equal(
    taskTitle({course: '国際ビジネス戦略', round: 11, label: 'レポート'}),
    '国際ビジネス戦略 第11回 レポート'
  );
  assert.equal(taskTitle({course: 'A &amp; B', round: null, label: '課題'}), 'A & B 課題');
  assert.equal(roundIn('第 3 回 期末レポート'), 3);
  assert.equal(taskLabel('期末レポートの提出'), '期末レポート');
  assert.equal(taskLabel('締め切り', 'quiz'), '小テスト');
});

test('資料から見つけた候補の名前は「授業名 第N回 レポート」。本文に回がなければ資料の回', async () => {
  const {db, repo} = await setup();
  db.prepare("INSERT INTO round (id, course_id, number, folder_name) VALUES ('R5', 'C1', 5, '第05回')").run();
  db.prepare("UPDATE material SET round_id = 'R5' WHERE course_id = 'C1'").run();
  db.prepare(
    "INSERT INTO material_text (sha256, page, text, method) VALUES ('h1', 2, 'レポートの提出期限：12月20日 17:00', 'text')"
  ).run();
  const {suggestions} = suggestTasks(repo, {today: '2026-12-14'});
  assert.deepEqual(
    suggestions.map((s) => [s.title, s.due, s.due_time]),
    [['管理会計 第5回 レポート', '2026-12-20', '17:00']]
  );
});

test('前の版で足した課題の名前を直す：足したときの名前のままのものだけ。updated_at は変えない', async () => {
  const {db, repo} = await setup();
  const {retitleTasks} = await import('../src/main/task-suggest.js');
  const line =
    '提出先：ディレクトリ第11回のレポート機能に作成したPPTファイルを添付して提出してください。 提出期限：次回授業の前日（12/21）24:00までです。';
  db.prepare("INSERT INTO material_text (sha256, page, text, method) VALUES ('h1', 10, ?, 'text')").run(line);
  // 前の版の名前（key の最後と同じ）で足した課題
  const found = findDeadlines([{page: 10, text: line}], {base: '2026-12-14', sha: 'h1'})[0];
  const add = (title, key) =>
    repo.saveTask(null, {
      title,
      course_id: 'C1',
      due: '2026-12-21',
      kind: 'report',
      source: 'material',
      from_key: key,
      material_id: '01J0000000000000000000000M',
      page: 10
    });
  const a = add(found.title, found.key);
  const b = add('自分で直した名前', found.key.replace('h1:10', 'h1:11'));
  const c = add('＊提出可能日は からとする', 'h9:3:2026-12-15:＊提出可能日は からとする'); // 本文がない・もう拾わない行
  const before = repo.get('task', a.id).updated_at;
  assert.equal(retitleTasks(repo), 2);
  assert.equal(repo.get('task', a.id).title, '管理会計 第11回 レポート');
  assert.equal(repo.get('task', a.id).updated_at, before);
  assert.equal(repo.get('task', b.id).title, '自分で直した名前', '自分で書き換えた名前は変えない');
  assert.equal(repo.get('task', c.id).title, '管理会計 レポート');
  assert.equal(retitleTasks(repo), 0, '2 度目は何もしない');
});
