// 授業が終わるころに「出席を付けますか」と OS の通知で聞く（パソコン。SPEC §8.8・§12.1）。中身は shared/attendance.js の attendPlan。
// 1 分ごとに、終わりの時刻を過ぎて、まだ付けていない今日の授業を知らせる。アプリを閉じていて遅れたものは 6 時間まで
// （ただし日をまたいだものは出さない。ホームの「今日の出席」に出るのは今日の授業だけなので）。
// 出した印は、この端末だけの設定（scheduler.attendNotified）に残す（同じ知らせを 2 度出さない。ほかの端末は自分で知らせる）
import {DEFAULT_MINUTES, attendPlan} from '../shared/attendance.js';
import {LATE_MAX} from './task-notify.js';

const FIRED_MAX = 300;
const FIRED_KEY = 'scheduler.attendNotified';

const jstDate = (ms) => new Date(ms).toLocaleDateString('sv-SE', {timeZone: 'Asia/Tokyo'});

/**
 * @param {{repo, notifier: {show: Function}, now?: () => Date, log?: Function}} deps
 */
export function createAttendNotifier({repo, notifier, now = () => new Date(), log = () => {}}) {
  let timer = null;
  function tick() {
    try {
      // 社会人は時間割・出席を使わない（前に時間割へ置いたフォルダがあっても聞かない。v0.44.0）
      if (repo.getSetting('profile.role', null) === 'worker') return 0;
      const t = now().getTime();
      const today = jstDate(t);
      const plan = attendPlan({
        courses: repo.listCourses(),
        terms: repo.listTerms(),
        attendance: repo.listAttendance(),
        from: t - LATE_MAX,
        to: t,
        minutes: repo.getSetting('timetable.minutes', DEFAULT_MINUTES),
        today
      }).filter((n) => n.date === today);
      if (!plan.length) return 0;
      const fired = repo.getSetting(FIRED_KEY, []) ?? [];
      const done = new Set(fired);
      const fresh = plan.filter((n) => !done.has(n.key));
      if (!fresh.length) return 0;
      for (const n of fresh) notifier.show({title: n.title, body: n.body, route: '/'});
      repo.setSetting(FIRED_KEY, [...fired, ...fresh.map((n) => n.key)].slice(-FIRED_MAX));
      return fresh.length;
    } catch (e) {
      log(`出席の知らせ: ${e.message}`);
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
