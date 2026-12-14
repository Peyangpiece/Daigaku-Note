// 課題の締め切りを OS の通知で知らせる（パソコン。SPEC §8.6・§12.1）。前の日の夜と当日の朝（shared/tasks.js の notifyPlan）。
// 1 分ごとに、知らせる時刻を過ぎたものを出す。アプリを閉じていて遅れたものは 6 時間までなら出す（それより古いものは出さない）。
// 出した印は、この端末だけの設定（scheduler.taskNotified）に残す（開き直しても同じ知らせを 2 度出さない。ほかの端末は自分で知らせる）
import {notifyPlan} from '../shared/tasks.js';

export const LATE_MAX = 6 * 3600_000;
const FIRED_MAX = 300;
const FIRED_KEY = 'scheduler.taskNotified';

/**
 * @param {{repo, notifier: {show: Function}, now?: () => Date, log?: Function}} deps
 */
export function createTaskNotifier({repo, notifier, now = () => new Date(), log = () => {}}) {
  let timer = null;
  function tick() {
    try {
      const t = now().getTime();
      const names = new Map(repo.listCourses().map((c) => [c.id, c.name]));
      const tasks = repo.listTasks();
      // 足した・直した時より前の知らせは出さない（夜に「明日まで」の課題を入れて、すぐ知らせが出ないように）
      const touched = new Map(tasks.map((x) => [x.id, Date.parse(x.updated_at ?? x.created_at ?? '') || 0]));
      const plan = notifyPlan(tasks, {
        now: new Date(t - LATE_MAX),
        courseName: (id) => names.get(id) ?? ''
      }).filter((n) => n.at <= t && n.at > (touched.get(n.key.split(':')[0]) ?? 0));
      if (!plan.length) return 0;
      const fired = repo.getSetting(FIRED_KEY, []) ?? [];
      const done = new Set(fired);
      const fresh = plan.filter((n) => !done.has(n.key));
      if (!fresh.length) return 0;
      // 同じ課題の夜と朝が両方たまっていたら（夜から開いていなかった）、新しいほうだけ出す
      const latest = new Map();
      for (const n of fresh) latest.set(n.key.replace(/:(eve|morning)$/, ''), n);
      for (const n of latest.values()) notifier.show({title: n.title, body: n.body, route: '/'});
      repo.setSetting(FIRED_KEY, [...fired, ...fresh.map((n) => n.key)].slice(-FIRED_MAX));
      return latest.size;
    } catch (e) {
      log(`締め切りの知らせ: ${e.message}`);
      return 0;
    }
  }
  return {
    tick,
    start() {
      tick();
      timer ??= setInterval(tick, 60_000);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer);
      timer = null;
    }
  };
}
