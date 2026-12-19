// IPC の窓口：勉強時間（study.*。v0.44.2。shared/study.js）。index.js が register を呼ぶ（iPad の中〔src/local〕も同じ）。
// 画面が、資料を開いて読み書きしていた・クイズを解いていた秒を、ときどきまとめて送る。日付は日本時間の今日
import {ADD_MAX} from '../../shared/study.js';
import {todayJst} from '../../shared/schedule.js';
import {bad, id} from './common.js';

export function register({handle, repo}) {
  // materialId：開いていた資料（その資料のフォルダ・授業に足す）。courseId：クイズを解いていたフォルダ・授業。
  // どちらもないときは、フォルダの決まらない時間（今日の復習など）
  handle('study.add', ({materialId = '', courseId: cid = '', seconds}) => {
    if (repo.getSetting('ui.studyTime', true) === false) return {ok: true, off: true};
    if (!Number.isInteger(seconds) || seconds <= 0 || seconds > ADD_MAX) bad('時間が不正です');
    if (materialId === 'trial') return {ok: true}; // 試し書きは数えない
    let courseId = '';
    if (cid) {
      if (!repo.get('course', id(cid) ?? bad('フォルダが不正です'))) return {ok: true};
      courseId = cid;
    } else if (materialId) {
      const m = repo.get('material', id(materialId) ?? bad('資料が不正です'));
      if (!m) return {ok: true}; // 消した資料：数えない
      courseId = m.course_id ?? '';
    }
    repo.addStudy(todayJst(), courseId, seconds);
    return {ok: true};
  });
}
