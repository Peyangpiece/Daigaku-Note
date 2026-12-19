// 勉強時間の記録（v0.44.2。migrations/0023_study_time.sql）：資料を開いて読み書きしたり、クイズを解いたりしていた時間。
// 画面（app.js の studyTracker）が、窓が前にあって、最後に触ってから IDLE_SEC 以内のあいだだけ数え、まとめて main に送る。
// ここはまとめ方（今日・今週・7 日の棒・フォルダごと）と言い方。副作用なし
import {addDays, weekdayOf} from './holidays.js';

/** 何もしないでいたら数えるのをやめるまで（秒）。資料を読んでいるあいだは触らないことも多いので長めに */
export const IDLE_SEC = 180;
/** 数える間（秒）と、main に送る間（秒） */
export const TICK_SEC = 15;
export const FLUSH_SEC = 60;
/** 1 回に送れる秒の上限（数え間違いで大きな値が入らないように） */
export const ADD_MAX = 3600;
/** 画面に渡す日数（今週・7 日の棒に足りる分） */
export const STUDY_DAYS = 14;

/** 秒の言い方（1時間20分・45分・1分未満） */
export function studyText(sec) {
  const m = Math.floor((sec ?? 0) / 60);
  if (m < 1) return '1分未満';
  const h = Math.floor(m / 60);
  return h ? `${h}時間${m % 60 ? `${m % 60}分` : ''}` : `${m}分`;
}

/** その日を含む週の月曜（YYYY-MM-DD） */
export const weekStart = (day) => addDays(day, -((weekdayOf(day) + 6) % 7));

/**
 * まとめる。rows は {day, course_id, seconds}（端末ごとの行。足して出す）
 * @returns {{today: number, week: number, days: {day: string, seconds: number}[], courses: {courseId: string, seconds: number}[]}}
 * days：今日までの 7 日（古い順）。courses：今週のフォルダごと（多い順。'' は除く）
 */
export function studySummary(rows, today) {
  const byDay = new Map();
  const byCourse = new Map();
  const monday = weekStart(today);
  for (const r of rows ?? []) {
    const s = Number(r.seconds) || 0;
    if (s <= 0 || r.day > today) continue;
    byDay.set(r.day, (byDay.get(r.day) ?? 0) + s);
    if (r.day >= monday && r.course_id) byCourse.set(r.course_id, (byCourse.get(r.course_id) ?? 0) + s);
  }
  const days = Array.from({length: 7}, (_, i) => {
    const day = addDays(today, i - 6);
    return {day, seconds: byDay.get(day) ?? 0};
  });
  let week = 0;
  for (const [day, s] of byDay) if (day >= monday) week += s;
  return {
    today: byDay.get(today) ?? 0,
    week,
    days,
    courses: [...byCourse].map(([courseId, seconds]) => ({courseId, seconds})).sort((a, b) => b.seconds - a.seconds)
  };
}

/** 数える仕組み（画面の時計とタイマーを渡す）。active() が真のあいだ TICK_SEC ごとに足し、FLUSH_SEC ごとに send する */
export function createStudyMeter({active, target, send, now = () => Date.now()}) {
  const pending = new Map(); // 送る先（materialId か ''）→ 秒
  let last = now();
  let sinceFlush = 0;
  const flush = () => {
    sinceFlush = 0;
    for (const [key, seconds] of pending) if (seconds > 0) send(key, Math.min(seconds, ADD_MAX));
    pending.clear();
  };
  return {
    /** TICK_SEC ごとに呼ぶ。止まっていた（スリープなど）ぶんは数えない */
    tick() {
      const t = now();
      const gap = Math.round((t - last) / 1000);
      last = t;
      const key = target();
      if (key !== null && active() && gap > 0 && gap <= TICK_SEC * 2) pending.set(key, (pending.get(key) ?? 0) + gap);
      sinceFlush += Math.max(0, Math.min(gap, TICK_SEC * 2));
      if (sinceFlush >= FLUSH_SEC) flush();
    },
    flush,
    get pending() {
      return [...pending.values()].reduce((a, b) => a + b, 0);
    }
  };
}
