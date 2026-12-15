// IPC の窓口：出席（attendance.*。v0.41.0。docs/SPEC.md §8.8）。index.js が register を呼ぶ（iPad の中〔src/local〕も同じ）。
// 出席は自分で付ける記録。授業の曜日・時限・教室・欠席の上限は course.update（ipc/terms.js）で変える
import {STATUSES} from '../../shared/attendance.js';
import {validDate} from '../../shared/tasks.js';
import {bad, id} from './common.js';

export function register({handle, ctx, repo}) {
  // 授業 1 回ぶんの出席を付ける。status が null なら付けていない状態に戻す
  handle('attendance.set', ({courseId, date, status}) => {
    const cid = id(courseId) ?? bad('この授業は見つかりませんでした');
    if (!repo.get('course', cid)) bad('この授業は見つかりませんでした');
    if (!validDate(date)) bad('日付が正しくありません');
    if (status !== null && !STATUSES.includes(status)) bad('出席の種類が正しくありません');
    const r = repo.setAttendance(cid, date, status);
    ctx.onAttendanceChanged?.(); // 出席を聞く知らせを組み直す
    return {attendance: r};
  });
  // まとめて付ける（授業の画面の「付けていない回をまとめて出席にする」と、その取り消し）。status が null なら付けていない状態に戻す
  handle('attendance.setMany', ({courseId, dates, status}) => {
    const cid = id(courseId) ?? bad('この授業は見つかりませんでした');
    if (!repo.get('course', cid)) bad('この授業は見つかりませんでした');
    if (!Array.isArray(dates) || dates.length > 60 || !dates.every(validDate)) bad('日付が正しくありません');
    if (status !== null && !STATUSES.includes(status)) bad('出席の種類が正しくありません');
    for (const date of new Set(dates)) repo.setAttendance(cid, date, status);
    ctx.onAttendanceChanged?.();
    return {count: new Set(dates).size};
  });
}
