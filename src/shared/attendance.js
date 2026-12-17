// 時間割と出席（v0.41.0。docs/SPEC.md §8.8・migrations/0019_attendance.sql）：授業日・数え方・欠席の上限・出席を聞く時刻。副作用なし。
// 出席は自分で付ける記録（LMS・教務システムからは読まない）。授業日は学期の設定（休講日・振替授業日・学年暦の授業回）から数える
import {termRoundDates, currentTerm} from './term.js';
import {jstMs} from './tasks.js';
import {addDays} from './holidays.js';

export const STATUSES = ['present', 'late', 'absent', 'cancelled'];
export const STATUS_LABEL = {present: '出席', late: '遅刻', absent: '欠席', cancelled: '休講'};
/** 授業の長さ（分）の既定。設定 timetable.minutes で変えられる */
export const DEFAULT_MINUTES = 90;
export const MINUTES_CHOICES = [60, 75, 90, 95, 100, 105, 110, 120];
export const LIMIT_MAX = 30;
export const ROOM_MAX = 40;
// 時限は 1〜7 限（course.update の period と同じ範囲）
export const PERIOD_COUNT = 7;

/** 時限の開始時刻 {1: 'HH:MM', …} を整える（1〜7 限・正しい時刻だけ残す）。1 つもなければ null */
export function cleanPeriods(p) {
  if (!p || typeof p !== 'object') return null;
  const out = {};
  for (let i = 1; i <= PERIOD_COUNT; i++) {
    const v = p[i];
    if (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) out[i] = v;
  }
  return Object.keys(out).length ? out : null;
}

// 時間割の型（v0.43.0。migrations/0021）：授業の曜日は 月〜金（5）か 月〜土（6）。何限までは 1〜7
export const DAY_CHOICES = {5: ['月', '火', '水', '木', '金'], 6: ['月', '火', '水', '木', '金', '土']};
export const COUNT_CHOICES = [4, 5, 6, 7];
const toMin = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/** 時限の終わりの時刻：始まりのある時限だけ、始まりより後のものだけ残す。1 つもなければ null */
export function cleanEnds(ends, starts) {
  const e = cleanPeriods(ends);
  if (!e || !starts) return null;
  const out = {};
  for (const [k, v] of Object.entries(e)) if (starts[k] && toMin(v) > toMin(starts[k])) out[k] = v;
  return Object.keys(out).length ? out : null;
}

const parse = (json) => {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
};

/**
 * 学期の時間割の型：{set: 決めたか, days: 5|6, count, starts: {時限: 'HH:MM'}|null, ends: …|null}。
 * 保存した学期（days・period_count・periods_json・period_ends_json）と、セットアップの下書き（days・periodCount・periods・periodEnds）の両方を読む。
 * 決めていなければ 月〜金・5 限（始まりの時刻が 6 限より後まであればそこまで）
 */
export function termLayout(term) {
  const starts = cleanPeriods(term?.periods ?? parse(term?.periods_json));
  const ends = cleanEnds(term?.periodEnds ?? parse(term?.period_ends_json), starts);
  const d = Number(term?.days);
  const c = Number(term?.periodCount ?? term?.period_count);
  const set = d === 5 || d === 6;
  const count =
    Number.isInteger(c) && c >= 1 && c <= PERIOD_COUNT ? c : Math.max(5, ...Object.keys(starts ?? {}).map(Number));
  return {set, days: d === 6 ? 6 : 5, count, starts, ends};
}

/** 欠席できる回数の既定：回数の 3 分の 1 未満（15 回なら 4 回まで。5 回で 3 分の 1 になる） */
export const defaultLimit = (rounds = 15) => Math.max(0, Math.ceil((Number(rounds) || 15) / 3) - 1);

/** その授業の欠席の上限（自分で決めていなければ既定） */
export const limitOf = (course, term) =>
  Number.isInteger(course?.absence_limit) ? course.absence_limit : defaultLimit(term?.rounds ?? 15);

/**
 * 授業の学期。LMS の授業・今学期のフォルダはその学期。「いつも出す」フォルダは今の学期（なければ最後の学期）
 */
export function termFor(course, terms = [], today) {
  if (course?.kind === 'folder' && course.scope === 'always') return currentTerm(terms, today) ?? terms.at(-1) ?? null;
  return terms.find((t) => t.id === course?.term_id) ?? null;
}

/** 授業日（学期の中で、その曜日の授業を行う日。休講日・祝日を飛ばし、振替授業日を数える）。曜日がなければ空 */
export function classDates(course, term) {
  if (!course?.weekday || !term) return [];
  return termRoundDates(term, course.weekday);
}

/** 時限の始まりと終わり（'HH:MM'）。終わりは時間割の型で決めた時刻、なければ始まり＋授業の長さ。時刻の設定がなければ null */
export function classTime(term, course, minutes = DEFAULT_MINUTES) {
  const periods = parse(term?.periods_json);
  const start = course?.period ? periods?.[course.period] : null;
  if (!start || !/^\d{2}:\d{2}$/.test(start)) return null;
  const fixed = cleanEnds(parse(term?.period_ends_json), cleanPeriods(periods))?.[course.period];
  if (fixed) return {start, end: fixed};
  // 日をまたぐ授業は、その日の 23:59 に終わるとみなす（出席を聞く時刻が前の朝にならないように）
  const m = Math.min(Number(start.slice(0, 2)) * 60 + Number(start.slice(3)) + minutes, 23 * 60 + 59);
  const end = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return {start, end};
}

/**
 * 出席のまとめ。records：この授業の出席の行。today までの授業日を数える（付けた日が授業日の一覧になくても数える。補講など）。
 * 戻り：{dates, held, present, late, absent, cancelled, unmarked: 付けていない過ぎた授業日, limit, left: あと何回休めるか, level}
 * level：'ok'・'warn'（あと 1 回）・'last'（もう休めない）・'over'（上限を超えた）
 */
export function summarize(course, term, records = [], today) {
  const dates = classDates(course, term);
  const byDate = new Map(records.filter((r) => r.course_id === course.id).map((r) => [r.date, r.status]));
  const held = [
    ...new Set([...dates.filter((d) => d <= today), ...[...byDate.keys()].filter((d) => d <= today)])
  ].sort();
  const count = (s) => [...byDate.values()].filter((v) => v === s).length;
  const absent = count('absent');
  const limit = limitOf(course, term);
  const left = limit - absent;
  return {
    dates,
    held,
    present: count('present'),
    late: count('late'),
    absent,
    cancelled: count('cancelled'),
    unmarked: held.filter((d) => !byDate.has(d)),
    status: (d) => byDate.get(d) ?? null,
    limit,
    left,
    level: left < 0 ? 'over' : left === 0 ? 'last' : left === 1 ? 'warn' : 'ok'
  };
}

/** 欠席の上限の言葉（注意が要らなければ空） */
export function limitText(s) {
  if (s.level === 'over') return `欠席が上限（${s.limit} 回）を超えています`;
  if (s.level === 'last') return `欠席が上限の ${s.limit} 回になりました。これ以上は休めません`;
  if (s.level === 'warn') return `欠席はあと 1 回まで（上限 ${s.limit} 回）`;
  return '';
}

/**
 * 出席を聞く知らせ：授業が終わる時刻に「〇〇 の出席を付けますか」。まだ付けていない授業日だけ。
 * from〜to（ミリ秒）の間に終わる授業。欠席が上限に近ければ本文で知らせる。
 * 戻り：[{key, at, title, body, kind: 'attendance', courseId, date}]
 */
export function attendPlan({courses = [], terms = [], attendance = [], from, to, minutes = DEFAULT_MINUTES, today}) {
  const out = [];
  const marked = new Set(attendance.map((r) => r.id));
  const first = new Date(from).toLocaleDateString('sv-SE', {timeZone: 'Asia/Tokyo'});
  const last = new Date(to).toLocaleDateString('sv-SE', {timeZone: 'Asia/Tokyo'});
  for (const c of courses) {
    if (c.hidden || !c.weekday || !c.period) continue;
    const term = termFor(c, terms, today ?? first);
    const time = classTime(term, c, minutes);
    if (!time) continue;
    const s = summarize(c, term, attendance, today ?? first);
    for (const date of s.dates) {
      if (date < addDays(first, -1) || date > last || marked.has(`${c.id}:${date}`)) continue;
      const at = jstMs(date, time.end);
      if (at < from || at > to) continue;
      const warn = s.left <= 1 ? `欠席は今まで ${s.absent} 回（上限 ${s.limit} 回）。` : '';
      out.push({
        key: `att:${c.id}:${date}`,
        at,
        title: `${c.name} の出席を付けますか`,
        body: `${warn}ホームの「今日の出席」で付けられます`,
        kind: 'attendance',
        courseId: c.id,
        date
      });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
