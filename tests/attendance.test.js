// 時間割と出席（shared/attendance.js・db/repo.js。SPEC §8.8）
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/main/db/db.js';
import {Repo} from '../src/main/db/repo.js';
import {
  attendPlan,
  cleanPeriods,
  classDates,
  classTime,
  defaultLimit,
  limitOf,
  limitText,
  summarize,
  termFor,
  termLayout
} from '../src/shared/attendance.js';
import {presetTimes} from '../src/shared/schedule.js';

const at = (s) => Date.parse(`${s}+09:00`);
const TERM = {
  id: 'T',
  rounds: 15,
  start_date: '2026-10-01',
  end_date: '2027-01-31',
  periods_json: JSON.stringify({1: '09:00', 2: '10:45', 3: '13:00'}),
  holidays_json: JSON.stringify(['2026-10-26'])
};
const C = {id: 'C1', name: '管理会計', term_id: 'T', weekday: '月', period: 2, kind: 'lms'};

test('欠席できる回数：回数の 3 分の 1 未満。自分で決めればそれ', () => {
  assert.equal(defaultLimit(15), 4);
  assert.equal(defaultLimit(14), 4);
  assert.equal(defaultLimit(12), 3);
  assert.equal(defaultLimit(8), 2);
  assert.equal(limitOf(C, TERM), 4);
  assert.equal(limitOf({...C, absence_limit: 2}, TERM), 2);
  assert.equal(limitOf({...C, absence_limit: 0}, TERM), 0);
});

test('授業日：休講日・祝日を飛ばす。時限の時刻と授業の長さから終わる時刻', () => {
  const d = classDates(C, TERM);
  assert.equal(d[0], '2026-10-05');
  assert.ok(!d.includes('2026-10-12'), 'スポーツの日');
  assert.ok(!d.includes('2026-10-26'), '学期の休講日');
  assert.ok(d.every((x) => new Date(`${x}T00:00:00Z`).getUTCDay() === 1));
  assert.deepEqual(classDates({...C, weekday: null}, TERM), []);
  assert.deepEqual(classTime(TERM, C), {start: '10:45', end: '12:15'});
  assert.deepEqual(classTime(TERM, C, 105), {start: '10:45', end: '12:30'});
  assert.equal(classTime(TERM, {...C, period: 6}), null);
  assert.deepEqual(classTime({...TERM, periods_json: '{"7":"23:00"}'}, {...C, period: 7}), {
    start: '23:00',
    end: '23:59'
  });
  assert.equal(classTime({...TERM, periods_json: null}, C), null);
});

test('学期：いつも出すフォルダは今の学期', () => {
  const terms = [TERM, {...TERM, id: 'U', start_date: '2027-04-01', end_date: '2027-07-31'}];
  assert.equal(termFor(C, terms, '2026-12-14').id, 'T');
  assert.equal(termFor({kind: 'folder', scope: 'always', term_id: 'U'}, terms, '2026-12-14').id, 'T');
  assert.equal(termFor({kind: 'folder', scope: 'term', term_id: 'U'}, terms, '2026-12-14').id, 'U');
});

test('まとめ：出席・遅刻・欠席・休講を数え、付けていない日と欠席の上限を出す', () => {
  const d = classDates(C, TERM);
  const rec = (date, status) => ({id: `C1:${date}`, course_id: 'C1', date, status});
  const records = [rec(d[0], 'present'), rec(d[1], 'late'), rec(d[2], 'absent'), rec(d[3], 'cancelled')];
  const today = d[5];
  let s = summarize(C, TERM, records, today);
  assert.deepEqual([s.present, s.late, s.absent, s.cancelled, s.limit, s.left, s.level], [1, 1, 1, 1, 4, 3, 'ok']);
  assert.deepEqual(s.unmarked, [d[4], d[5]]);
  assert.equal(s.status(d[2]), 'absent');
  assert.equal(limitText(s), '');
  s = summarize({...C, absence_limit: 2}, TERM, records, today);
  assert.equal(s.level, 'warn');
  assert.match(limitText(s), /あと 1 回/);
  s = summarize({...C, absence_limit: 1}, TERM, records, today);
  assert.equal(s.level, 'last');
  s = summarize({...C, absence_limit: 0}, TERM, records, today);
  assert.equal(s.level, 'over');
  assert.match(limitText(s), /超えて/);
  // 授業日の一覧にない日（補講）に付けたものも数える
  s = summarize(C, TERM, [...records, rec('2026-10-07', 'present')], today);
  assert.equal(s.present, 2);
});

test('出席を聞く知らせ：授業の終わる時刻に、まだ付けていない回だけ。上限が近ければ本文で知らせる', () => {
  const d = classDates(C, TERM);
  const courses = [C, {...C, id: 'C2', name: '統計学', period: null}, {...C, id: 'C3', name: '非表示', hidden: 1}];
  const from = at(`${d[1]}T00:00:00`);
  const to = at(`${d[2]}T23:59:00`);
  let plan = attendPlan({courses, terms: [TERM], attendance: [], from, to, today: d[1]});
  assert.deepEqual(
    plan.map((n) => [n.key, n.at]),
    [
      [`att:C1:${d[1]}`, at(`${d[1]}T12:15:00`)],
      [`att:C1:${d[2]}`, at(`${d[2]}T12:15:00`)]
    ]
  );
  assert.equal(plan[0].title, '管理会計 の出席を付けますか');
  assert.doesNotMatch(plan[0].body, /欠席/);
  const absent = [d[0]].map((x) => ({id: `C1:${x}`, course_id: 'C1', date: x, status: 'absent'}));
  plan = attendPlan({
    courses: [{...C, absence_limit: 2}],
    terms: [TERM],
    attendance: [...absent, {id: `C1:${d[1]}`, course_id: 'C1', date: d[1], status: 'present'}],
    from,
    to,
    today: d[1]
  });
  assert.equal(plan.length, 1, '付けた回は聞かない');
  assert.match(plan[0].body, /欠席は今まで 1 回（上限 2 回）/);
});

test('出席の行：授業と日付で 1 行。付け直す・消す。同期の記録が残る', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dn-att-'));
  const {db} = await openDatabase(path.join(dir, 'a.sqlite'));
  const repo = new Repo(db);
  const a = repo.setAttendance('C1', '2026-12-14', 'present');
  assert.equal(a.id, 'C1:2026-12-14');
  assert.equal(repo.setAttendance('C1', '2026-12-14', 'late').status, 'late');
  assert.equal(repo.listAttendance().length, 1);
  assert.equal(repo.setAttendance('C1', '2026-12-14', null), null);
  assert.equal(repo.listAttendance().length, 0);
  const ops = db
    .prepare("SELECT op FROM change_log WHERE tbl = 'attendance' ORDER BY seq")
    .all()
    .map((r) => r.op);
  assert.equal(ops.join(''), 'uud');
});

async function setupDb() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dn-att-'));
  const {db} = await openDatabase(path.join(dir, 'a.sqlite'));
  const repo = new Repo(db);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(
    `INSERT INTO term (id, label, year, folder, start_date, end_date, rounds, periods_json, holidays_json)
     VALUES ('T', '後期', 2026, '2026後期', ?, ?, 15, ?, ?)`
  ).run(TERM.start_date, TERM.end_date, TERM.periods_json, TERM.holidays_json);
  db.prepare(
    `INSERT INTO course (id, term_id, name, folder_name, kind, hidden, weekday, period, created_at, updated_at)
     VALUES ('C1', 'T', '管理会計', '管理会計', 'lms', 0, '月', 2, '2026-10-01', '2026-10-01')`
  ).run();
  return {db, repo};
}

test('パソコンの出席の知らせ：授業が終わったら 1 度だけ。付けた回・日をまたいだ回は出さない', async () => {
  const {repo} = await setupDb();
  const {createAttendNotifier} = await import('../src/main/attend-notify.js');
  const shown = [];
  let clock = new Date(at('2026-12-14T12:00:00'));
  const n = createAttendNotifier({repo, notifier: {show: (x) => shown.push(x)}, now: () => clock});
  assert.equal(n.tick(), 0, '終わる前');
  clock = new Date(at('2026-12-14T12:16:00'));
  assert.equal(n.tick(), 1);
  assert.equal(shown[0].title, '管理会計 の出席を付けますか');
  assert.equal(shown[0].route, '/');
  assert.equal(n.tick(), 0, '2 度は出さない');
  // 次の週：付けてあれば聞かない
  repo.setAttendance('C1', '2026-12-21', 'present');
  clock = new Date(at('2026-12-21T13:00:00'));
  assert.equal(n.tick(), 0);
  // 授業の長さを変えると、終わる時刻が変わる
  repo.setSetting('timetable.minutes', 120);
  clock = new Date(at('2027-01-18T12:30:00'));
  assert.equal(n.tick(), 0, '120 分なら 12:45 に終わる（1/11 は成人の日で休み）');
  clock = new Date(at('2027-01-18T12:46:00'));
  assert.equal(n.tick(), 1);
  // 遅い時限：日をまたいだら、前の日のものは出さない（6 時間の内でも）
  repo.db.prepare(`UPDATE term SET periods_json = ? WHERE id = 'T'`).run(JSON.stringify({2: '20:00'}));
  clock = new Date(at('2027-01-26T00:30:00'));
  assert.equal(n.tick(), 0);
  clock = new Date(at('2027-01-25T22:00:00'));
  assert.equal(n.tick(), 1);
});

test('iPad の知らせ：課題と出席をいっしょに預け、前に預けたものは取り消す', async () => {
  const {repo} = await setupDb();
  const {createPadTaskNotify} = await import('../src/local/task-notify.js');
  const calls = {schedule: [], cancel: []};
  let pending = [
    {id: 1, extra: {kind: 'attendance'}},
    {id: 2, extra: {kind: 'other'}}
  ];
  const plugin = {
    checkPermissions: async () => ({display: 'granted'}),
    getPending: async () => ({notifications: pending}),
    cancel: async (x) => calls.cancel.push(x),
    schedule: async (x) => calls.schedule.push(x)
  };
  const clock = new Date(at('2026-12-14T08:00:00'));
  const pad = createPadTaskNotify({repo, plugin, now: () => clock});
  const r = await pad.refresh();
  assert.equal(r.scheduled, 1, '7 日先まで：12/14 の 1 回（12/21 は 7 日より先）');
  assert.deepEqual(calls.cancel[0].notifications, [{id: 1}], 'ほかの種類の知らせは残す');
  const s = calls.schedule[0].notifications[0];
  assert.equal(s.extra.kind, 'attendance');
  assert.equal(s.schedule.at.getTime(), at('2026-12-14T12:15:00'));
  // 付けたら、その回は預け直したときに外れる
  repo.setAttendance('C1', '2026-12-14', 'absent');
  pending = [];
  assert.equal((await pad.refresh()).scheduled, 0);
});

test('時限の時刻：1〜7 限の正しい時刻だけ残す。1 つもなければ null（学期の設定で自分で入れる）', () => {
  assert.deepEqual(cleanPeriods({1: '09:00', 2: '25:00', 3: '13:5', 4: '14:45', 8: '18:00', x: '10:00'}), {
    1: '09:00',
    4: '14:45'
  });
  assert.equal(cleanPeriods({1: '', 2: ''}), null);
  assert.equal(cleanPeriods(null), null);
  assert.equal(cleanPeriods('09:00'), null);
});

test('時間割の型：曜日・何限まで・終わりの時刻を読み、終わりの時刻があれば出席を聞く時刻に使う', () => {
  // 決めていない学期：月〜金・5 限（始まりの時刻が 6 限まであれば 6 限）
  assert.deepEqual(termLayout(null), {set: false, days: 5, count: 5, starts: null, ends: null});
  assert.equal(termLayout({periods_json: JSON.stringify({1: '09:00', 6: '18:15'})}).count, 6);
  const term = {
    days: 6,
    period_count: 4,
    periods_json: JSON.stringify({1: '09:00', 2: '10:50'}),
    // 2 限は始まりより前なので捨てる。3 限は始まりがないので捨てる
    period_ends_json: JSON.stringify({1: '10:40', 2: '10:00', 3: '14:40'})
  };
  assert.deepEqual(termLayout(term), {
    set: true,
    days: 6,
    count: 4,
    starts: {1: '09:00', 2: '10:50'},
    ends: {1: '10:40'}
  });
  // セットアップの下書きの形も読む
  assert.deepEqual(termLayout({days: 5, periodCount: 7, periods: {1: '08:50'}, periodEnds: {1: '10:20'}}), {
    set: true,
    days: 5,
    count: 7,
    starts: {1: '08:50'},
    ends: {1: '10:20'}
  });
  // 終わりの時刻があればそれ、なければ始まり＋授業の長さ
  assert.deepEqual(classTime(term, {period: 1}, 90), {start: '09:00', end: '10:40'});
  assert.deepEqual(classTime(term, {period: 2}, 100), {start: '10:50', end: '12:30'});
  // 型の時刻：名前の「100分」から終わりを出す
  assert.deepEqual(presetTimes('100分・9:00開始').ends[1], '10:40');
  assert.equal(presetTimes('知らない型'), null);
});
