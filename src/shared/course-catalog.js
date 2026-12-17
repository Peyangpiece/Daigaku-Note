// 同じ大学の授業の候補（docs/SPEC.md §8.9。v0.42.0）：授業名・担当教員・教室を、大学のサイトのドメインごとにサーバーに集め、
// 授業名を入れているときに候補として出す。サーバー（server/plan-worker/src/catalog.js）とアプリで同じ決まりを使う。副作用なし。
// だれが入れたかは持たない。2 人以上（端末ごとの番号で数える）が同じ組を入れたものだけを、ほかの人の候補に出す
import {PERIOD_COUNT, ROOM_MAX, cleanEnds, cleanPeriods} from './attendance.js';

export const NAME_MAX = 80;
export const TEACHER_MAX = 40;
export {ROOM_MAX};
/** ほかの人の候補に出すのに要る人数 */
export const MIN_PEOPLE = 2;
/** 1 回に送れる組の数・候補の数 */
export const SUBMIT_MAX = 20;
export const SUGGEST_MAX = 8;

/** 比べるための形：全角・半角をそろえ、空白を詰め、小文字に */
export const norm = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toLowerCase();

const clip = (s, max) =>
  String(s ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** 送る・置く 1 組。授業名がないか、担当教員も教室もないものは null（名前だけでは候補にしない） */
export function cleanEntry(e) {
  const name = clip(e?.name, NAME_MAX);
  const teacher = clip(e?.teacher, TEACHER_MAX);
  const room = clip(e?.room, ROOM_MAX);
  if (!name || (!teacher && !room)) return null;
  return {name, teacher, room};
}

/** 組の見分け（授業名・担当教員・教室の 3 つがそろって同じなら同じ組） */
export const entryKey = (e) => [e.name, e.teacher, e.room].map(norm).join('\u0001');

/** 大学のサイトの組織のドメイン（例 aichi-edu.ac.jp）として使える形か */
export const validDomain = (d) =>
  typeof d === 'string' && d.length <= 100 && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(d);

/** 端末ごとの番号（候補の人数を数えるためだけ。だれかは分からない） */
export const validClient = (c) => typeof c === 'string' && /^[0-9a-f]{32}$/.test(c);

/** 入れた文字に合う候補を並べる：名前の頭が合うもの → 人数の多いもの。同じ組は 1 つに */
export function rankSuggestions(q, entries, max = SUGGEST_MAX) {
  const qn = norm(q);
  if (!qn) return [];
  const seen = new Set();
  return entries
    .map((e) => ({e, at: norm(e.name).indexOf(qn)}))
    .filter(({at}) => at >= 0)
    .sort((a, b) => (a.at === 0 ? 0 : 1) - (b.at === 0 ? 0 : 1) || (b.e.n ?? 0) - (a.e.n ?? 0))
    .map(({e}) => e)
    .filter((e) => {
      const k = entryKey(e);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, max);
}

// ---- 同じ大学の時間割の型（v0.43.0。SPEC §8.8）：授業の曜日・何限まで・各時限の始まりと終わり ----

/**
 * 送る・置く時間割の型 {days: 5|6, count: 1〜7, starts, ends}。始まりの時刻が 1 つもなければ null。
 * 何限までより後の時限の時刻は捨てる
 */
export function cleanLayout(raw) {
  const days = Number(raw?.days);
  const count = Number(raw?.count);
  if (![5, 6].includes(days) || !Number.isInteger(count) || count < 1 || count > PERIOD_COUNT) return null;
  const within = (p) =>
    p && typeof p === 'object' ? Object.fromEntries(Object.entries(p).filter(([k]) => Number(k) <= count)) : null;
  const starts = cleanPeriods(within(raw?.starts));
  if (!starts) return null;
  return {days, count, starts, ends: cleanEnds(within(raw?.ends), starts) ?? {}};
}

/** 型の見分け（曜日・何限まで・時刻がすべて同じなら同じ型） */
export const layoutKey = (l) => {
  const times = (p) => Array.from({length: PERIOD_COUNT}, (_, i) => p?.[i + 1] ?? '').join(',');
  return [l.days, l.count, times(l.starts), times(l.ends)].join('|');
};
