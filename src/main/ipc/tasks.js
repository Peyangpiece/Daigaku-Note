// IPC の窓口：課題と締め切り（task.*。v0.40.0。docs/SPEC.md §8.7）。index.js が register を呼ぶ（iPad の中〔src/local〕も同じ）。
// 課題は自分で入れるか、資料の本文から見つけた候補（task.suggest）を足す。LMS の課題は読まない（§6.12）
import {cleanTask} from '../../shared/tasks.js';
import {suggestTasks} from '../task-suggest.js';
import {todayJst} from '../../shared/schedule.js';
import {createSearch} from '../search.js';
import {bad, id} from './common.js';

/** 候補を「足さない」にした印の数の上限（古いものから捨てる） */
const DISMISS_MAX = 500;

export function register({handle, ctx, repo, log}) {
  const changed = () => ctx.onTasksChanged?.(); // 知らせ（PC は main/task-notify.js、iPad は src/local/task-notify.js）を組み直す
  const taskId = (v) => id(v) ?? bad('この課題は見つかりませんでした');

  handle('task.list', () => repo.listTasks());

  handle('task.save', ({id: tid, task}) => {
    let row;
    try {
      row = cleanTask(task);
    } catch (e) {
      bad(e.message);
    }
    const r = repo.saveTask(tid ? taskId(tid) : null, row);
    changed();
    return r;
  });

  handle('task.done', ({id: tid, done}) => {
    const r = repo.setTaskDone(taskId(tid), done !== false);
    changed();
    return r;
  });

  handle('task.remove', ({id: tid}) => {
    repo.removeTask(taskId(tid));
    changed();
    return {ok: true};
  });

  // 消した課題を戻す（v0.42.4：消したあとの知らせの「元に戻す」）。中身・済ませた日・資料から見つけた印を引き継いで足し直す
  // （同じ id で足し直すと、ほかの端末へ送った「消した」と順番が入れ替わることがあるので、新しい id にする）
  handle('task.restore', ({task}) => {
    let row;
    try {
      row = cleanTask(task);
    } catch (e) {
      bad(e.message);
    }
    const iso = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) && v.length <= 40 ? v : null);
    const fromMaterial = task?.source === 'material' && typeof task.from_key === 'string' && task.from_key;
    const r = repo.saveTask(null, {
      ...row,
      done_at: iso(task?.done_at),
      ...(fromMaterial ? {source: 'material', from_key: task.from_key.slice(0, 300)} : {})
    });
    changed();
    return r;
  });

  // 資料の本文から見つけた候補を足す（候補の印 from_key を残し、同じ候補を 2 度出さない）
  handle('task.adopt', ({suggestion}) => {
    const s = suggestion ?? {};
    let row;
    try {
      row = cleanTask(s);
    } catch (e) {
      bad(e.message);
    }
    const key = typeof s.key === 'string' ? s.key.slice(0, 300) : null;
    if (key && repo.listTasks().some((t) => t.from_key === key)) bad('この課題はもう入っています');
    const r = repo.saveTask(null, {
      ...row,
      source: 'material',
      from_key: key,
      material_id: id(s.material_id),
      page: Number.isInteger(s.page) ? s.page : null
    });
    changed();
    return r;
  });

  // 候補を「足さない」にする（ほかの端末でも出さないよう、設定として同期する）
  handle('task.dismiss', ({key}) => {
    if (typeof key !== 'string' || !key || key.length > 300) bad('候補が不正です');
    const list = repo.getSetting('tasks.dismissed', []) ?? [];
    if (!list.includes(key)) repo.setSetting('tasks.dismissed', [...list, key].slice(-DISMISS_MAX));
    return {ok: true};
  });

  /**
   * 資料の本文から、締め切りらしい所の候補。今の学期の授業の資料で、本文を読んであるもの。
   * まだ読んでいない資料があれば裏で読み始める（pending。読み終わったら画面が聞き直す）
   */
  handle('task.suggest', ({courseId} = {}) => {
    const {suggestions, unread} = suggestTasks(repo, {today: todayJst(), courseId});
    // まだ本文を読んでいない資料（読めない資料・iPad の中で読めないものは数えない。search.js の pending と同じ）
    ctx.search ??= createSearch({repo, log: (msg) => log.info(msg)});
    const pending = unread && ctx.search.pending() > 0;
    if (pending) ctx.search.index().catch((e) => log.warn(`task.suggest: ${e.message}`));
    return {suggestions, pending};
  });
}
