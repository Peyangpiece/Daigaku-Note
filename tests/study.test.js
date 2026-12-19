// 勉強時間の記録（src/shared/study.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADD_MAX,
  FLUSH_SEC,
  TICK_SEC,
  createStudyMeter,
  studySummary,
  studyText,
  weekStart
} from '../src/shared/study.js';

test('時間の言い方と週の始まり（月曜）', () => {
  assert.deepEqual([0, 59, 60, 45 * 60, 3600, 80 * 60].map(studyText), [
    '1分未満',
    '1分未満',
    '1分',
    '45分',
    '1時間',
    '1時間20分'
  ]);
  assert.equal(weekStart('2026-12-19'), '2026-12-14'); // 土曜 → その週の月曜
  assert.equal(weekStart('2026-12-14'), '2026-12-14');
  assert.equal(weekStart('2026-12-20'), '2026-12-14'); // 日曜は前の月曜からの週
});

test('まとめる：端末ごとの行を足し、今日・今週・7 日・今週のフォルダごと', () => {
  const rows = [
    {day: '2026-12-19', course_id: 'a', seconds: 600}, // パソコン
    {day: '2026-12-19', course_id: 'a', seconds: 300}, // iPad（同じ日・同じフォルダ）
    {day: '2026-12-18', course_id: 'b', seconds: 1200},
    {day: '2026-12-19', course_id: '', seconds: 120}, // 今日の復習（フォルダなし）
    {day: '2026-12-12', course_id: 'b', seconds: 999}, // 先週（今週に入れない・7 日の外）
    {day: '2026-12-20', course_id: 'a', seconds: 50} // 先の日付（時計のずれ）：数えない
  ];
  const s = studySummary(rows, '2026-12-19');
  assert.equal(s.today, 1020);
  assert.equal(s.week, 2220);
  assert.deepEqual(
    s.days.map((d) => [d.day, d.seconds]),
    [
      ['2026-12-13', 0],
      ['2026-12-14', 0],
      ['2026-12-15', 0],
      ['2026-12-16', 0],
      ['2026-12-17', 0],
      ['2026-12-18', 1200],
      ['2026-12-19', 1020]
    ]
  );
  assert.deepEqual(s.courses, [
    {courseId: 'b', seconds: 1200},
    {courseId: 'a', seconds: 900}
  ]);
  assert.equal(studySummary(undefined, '2026-12-19').week, 0);
});

test('数える仕組み：触っているあいだだけ足し、まとめて送る。スリープで空いたぶんは数えない', () => {
  let t = 0;
  let on = true;
  let key = 'm1';
  const sent = [];
  const m = createStudyMeter({active: () => on, target: () => key, send: (k, s) => sent.push([k, s]), now: () => t});
  const step = (sec) => {
    t += sec * 1000;
    m.tick();
  };
  for (let i = 0; i < 3; i++) step(TICK_SEC); // 45 秒
  assert.deepEqual(sent, [], 'まだ送らない');
  on = false;
  step(TICK_SEC); // 触っていない：数えない。60 秒たったので、それまでの 45 秒を送る
  assert.deepEqual(sent, [['m1', 45]]);
  on = true;
  step(TICK_SEC); // 15 秒
  step(600); // スリープから戻った：数えない
  key = null; // ホームなど：数えない。60 秒ぶんたったので、待っていた 15 秒を送る
  step(TICK_SEC);
  assert.deepEqual(sent, [
    ['m1', 45],
    ['m1', 15]
  ]);
  m.flush();
  assert.equal(sent.length, 2, '待っているものがなければ送らない');
  key = 'c:';
  step(TICK_SEC);
  m.flush();
  assert.deepEqual(sent.at(-1), ['c:', TICK_SEC]);
  assert.ok(FLUSH_SEC >= TICK_SEC && ADD_MAX >= FLUSH_SEC);
});
