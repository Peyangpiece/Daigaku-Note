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
  classDates,
  classTime,
  defaultLimit,
  limitOf,
  limitText,
  summarize,
  termFor
} from '../src/shared/attendance.js';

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
