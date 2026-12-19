// 試験日のカウントダウン（src/shared/exam.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import {countdownText, daysUntil, examDateText, upcomingExams, validExamDate} from '../src/shared/exam.js';

test('試験日の形と、あと何日か', () => {
  assert.ok(validExamDate('2027-02-28'));
  assert.ok(!validExamDate('2027-02-30') && !validExamDate('2027/02/28') && !validExamDate('') && !validExamDate(null));
  assert.equal(daysUntil('2027-02-28', '2026-12-19'), 71);
  assert.equal(daysUntil('2026-12-19', '2026-12-19'), 0);
  assert.equal(daysUntil('2026-12-18', '2026-12-19'), -1);
  assert.equal(daysUntil('2027-03-29', '2027-03-27'), 2, '夏時間などに左右されない（日付どうしで数える）');
  assert.deepEqual([45, 1, 0, -3].map(countdownText), [
    'あと 45 日',
    '明日が試験日',
    '今日が試験日',
    '試験日を過ぎました'
  ]);
  assert.equal(examDateText('2027-02-28'), '2027年2月28日（日）');
});

test('ホームに出す試験：これからのものを近い順に。過ぎた・隠した・日付のないものは出さない', () => {
  const courses = [
    {id: 'a', name: '簿記2級', exam_date: '2027-02-28'},
    {id: 'b', name: 'TOEIC', exam_date: '2027-01-10'},
    {id: 'c', name: '終わった試験', exam_date: '2026-11-01'},
    {id: 'd', name: '隠した', exam_date: '2027-01-01', hidden: 1},
    {id: 'e', name: '日付なし', exam_date: null},
    {id: 'f', name: '今日', exam_date: '2026-12-19'}
  ];
  assert.deepEqual(
    upcomingExams(courses, '2026-12-19').map((x) => [x.course.id, x.days]),
    [
      ['f', 0],
      ['b', 22],
      ['a', 71]
    ]
  );
  assert.deepEqual(upcomingExams(undefined, '2026-12-19'), []);
});
