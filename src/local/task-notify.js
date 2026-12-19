// 課題の締め切りを iPad の通知で知らせる（SPEC §8.7）。前の日の夜と当日の朝（shared/tasks.js の notifyPlan）。
// 授業が終わるころの「出席を付けますか」もいっしょに預ける（SPEC §8.8。shared/attendance.js の attendPlan。7 日先まで）。
// iPad のアプリは閉じていることが多いので、知らせる時刻を前もって iOS に預ける（@capacitor/local-notifications）。
// 預け直すのは：開いたとき・課題を変えたとき・ほかのアプリから戻ったとき・開いているあいだ 5 分ごと（ほかの端末で変えた課題が届く）
import {notifyId, notifyPlan} from '../shared/tasks.js';
import {DEFAULT_MINUTES, attendPlan} from '../shared/attendance.js';

export const PAD_NOTIFY_MAX = 60; // iOS が預かるのは 64 件まで（ほかの知らせの分を空けておく）
const ATTEND_DAYS = 7; // 出席の知らせを前もって預ける日数
const KINDS = new Set(['task', 'attendance']);

/**
 * @param {{repo, plugin: object|null, log?: Function, now?: () => Date}} deps plugin は Capacitor の LocalNotifications
 */
export function createPadTaskNotify({repo, plugin, log = () => {}, now = () => new Date()}) {
  let last = null; // 前に預けた中身（同じなら預け直さない）
  let running = null;

  async function sync() {
    if (!plugin) return {scheduled: 0};
    const on = repo.getSetting('ui.notifications', true) !== false;
    const names = new Map(repo.listCourses().map((c) => [c.id, c.name]));
    const t = now().getTime();
    const plan = on
      ? [
          ...notifyPlan(repo.listTasks(), {now: now(), courseName: (id) => names.get(id) ?? ''}).map((n) => ({
            ...n,
            kind: 'task'
          })),
          // 社会人は時間割・出席を使わない（v0.44.0）
          ...(repo.getSetting('profile.role', null) === 'worker'
            ? []
            : attendPlan({
                courses: repo.listCourses(),
                terms: repo.listTerms(),
                attendance: repo.listAttendance(),
                from: t,
                to: t + ATTEND_DAYS * 86400_000,
                minutes: repo.getSetting('timetable.minutes', DEFAULT_MINUTES),
                today: new Date(t).toLocaleDateString('sv-SE', {timeZone: 'Asia/Tokyo'})
              }))
        ]
          .filter((n) => n.at > t)
          .sort((a, b) => a.at - b.at)
          .slice(0, PAD_NOTIFY_MAX)
      : [];
    const sig = JSON.stringify(plan.map((n) => [n.key, n.at, n.title, n.body]));
    if (sig === last) return {scheduled: plan.length, same: true};
    // 知らせてよいか：はじめて課題・出席の知らせを預けるときに聞く（断られたら預けない）
    if (plan.length) {
      let perm = (await plugin.checkPermissions?.())?.display;
      if (perm === 'prompt' || perm === 'prompt-with-rationale') perm = (await plugin.requestPermissions())?.display;
      if (perm !== 'granted') {
        last = sig;
        return {scheduled: 0, denied: true};
      }
    }
    // 前に預けた課題・出席の知らせを取り消して、預け直す
    const pending = (await plugin.getPending())?.notifications ?? [];
    const mine = pending.filter((n) => KINDS.has(n.extra?.kind)).map((n) => ({id: n.id}));
    if (mine.length) await plugin.cancel({notifications: mine});
    if (plan.length)
      await plugin.schedule({
        notifications: plan.map((n) => ({
          id: notifyId(n.key),
          title: n.title,
          body: n.body,
          schedule: {at: new Date(n.at), allowWhileIdle: true},
          extra: {kind: n.kind, route: '/'}
        }))
      });
    last = sig;
    return {scheduled: plan.length};
  }

  /** 預け直す（重ねて呼ばれても 1 つずつ） */
  function refresh() {
    running = (running ?? Promise.resolve()).then(sync).catch((e) => {
      log(`締め切りの知らせを預けられませんでした: ${e.message}`);
      return {scheduled: 0, error: e.message};
    });
    return running;
  }
  return {refresh};
}
