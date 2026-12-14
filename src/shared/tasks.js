// 課題と締め切り（v0.40.0。docs/SPEC.md §8.7・migrations/0018_task.sql）：形の確かめ、並べ方、知らせる時刻、
// 資料の本文から締め切りらしい所を見つける。副作用なし（main・iPad・画面のどこからでも使う）。
// 日付はどれも日本時間の 'YYYY-MM-DD'、時刻は 'HH:MM'。LMS の課題（中身・提出状況・成績）は読まない（§6.12）

import {todayJst} from './schedule.js';

export const TASK_KINDS = ['report', 'quiz', 'exam', 'other'];
export const KIND_LABEL = {report: 'レポート', quiz: '小テスト', exam: '試験', other: 'その他'};
export const TITLE_MAX = 80;
export const NOTE_MAX = 1000;
/** 知らせる時刻：前日の夜と当日の朝（日本時間） */
export const NOTIFY_EVE = '19:00';
export const NOTIFY_MORNING = '08:00';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 'YYYY-MM-DD' が本当にある日か */
export function validDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
export const validTime = (s) => typeof s === 'string' && TIME_RE.test(s);

/** 'YYYY-MM-DD' に n 日足す */
export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** a から b まで何日か（b − a） */
export function daysBetween(a, b) {
  const t = (s) => Date.UTC(...s.split('-').map((v, i) => Number(v) - (i === 1 ? 1 : 0)));
  return Math.round((t(b) - t(a)) / 86400000);
}
/** 日本時間の日付と時刻 → その瞬間（ミリ秒） */
export function jstMs(date, hm = '00:00') {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hm.split(':').map(Number);
  return Date.UTC(y, m - 1, d, hh - 9, mm);
}

/**
 * 画面・同期から来た課題を、保存できる形に直す。直せないときは Error（message は画面にそのまま出せる日本語）
 * 戻り値：{title, due, due_time, kind, note, course_id, round_id}
 */
export function cleanTask(raw) {
  const title = String(raw?.title ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!title) throw new Error('課題の名前を入れてください');
  if (title.length > TITLE_MAX) throw new Error(`課題の名前は ${TITLE_MAX} 文字までです`);
  const due = String(raw?.due ?? '');
  if (!validDate(due)) throw new Error('締め切りの日を入れてください');
  const time = raw?.due_time ? String(raw.due_time) : null;
  if (time !== null && !validTime(time)) throw new Error('締め切りの時刻が正しくありません');
  const kind = raw?.kind == null || raw.kind === '' ? 'report' : TASK_KINDS.includes(raw.kind) ? raw.kind : 'other';
  const note = String(raw?.note ?? '').slice(0, NOTE_MAX);
  const id = (v) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : null);
  return {title, due, due_time: time, kind, note, course_id: id(raw?.course_id), round_id: id(raw?.round_id)};
}

/** 締め切りの瞬間（時刻がなければその日の終わり 23:59） */
export const dueMs = (t) => jstMs(t.due, t.due_time ?? '23:59');

/**
 * 並べる・分ける：まだのもの（締め切りの近い順）と済んだもの（新しく済ませた順）。
 * まだのものは、過ぎた・今日・明日・7 日以内・それより先に分ける（bucket）
 */
export function arrangeTasks(tasks, now = new Date()) {
  const today = todayJst(now);
  const open = [];
  const done = [];
  for (const t of tasks ?? []) {
    if (t.done_at) {
      done.push(t);
      continue;
    }
    const left = daysBetween(today, t.due);
    const past = dueMs(t) < now.getTime();
    const bucket = past ? 'over' : left === 0 ? 'today' : left === 1 ? 'tomorrow' : left <= 7 ? 'week' : 'later';
    open.push({...t, left, bucket});
  }
  open.sort((a, b) => dueMs(a) - dueMs(b) || String(a.title).localeCompare(String(b.title), 'ja'));
  done.sort((a, b) => String(b.done_at).localeCompare(String(a.done_at)));
  return {open, done};
}

/** 締め切りの言い方（「今日 23:59」「明日」「12月20日（金）」「2 日過ぎ」） */
export function dueLabel(t, now = new Date()) {
  const today = todayJst(now);
  const left = daysBetween(today, t.due);
  const time = t.due_time ? ` ${t.due_time}` : '';
  if (dueMs(t) < now.getTime()) return left < 0 ? `${-left} 日過ぎ` : `今日${time}（過ぎています）`;
  if (left === 0) return `今日${time}`;
  if (left === 1) return `明日${time}`;
  const [, m, d] = t.due.split('-').map(Number);
  const wd = '日月火水木金土'[new Date(`${t.due}T00:00:00Z`).getUTCDay()];
  return `${m}月${d}日（${wd}）${time}${left <= 7 ? `・あと ${left} 日` : ''}`;
}

/**
 * 知らせる時刻：前日の夜（NOTIFY_EVE）と当日の朝（NOTIFY_MORNING）。済んだもの・過ぎた時刻は出さない。
 * 当日の朝は、締め切りの時刻がそれより前なら出さない（前日の夜の知らせで足りる）。
 * 戻り値：[{key, at（ミリ秒）, title, body}]。key は端末をまたいで同じ（同じ知らせを 2 度出さない）
 */
export function notifyPlan(tasks, {now = new Date(), courseName = () => ''} = {}) {
  const out = [];
  for (const t of tasks ?? []) {
    if (t.done_at || !validDate(t.due)) continue;
    const course = courseName(t.course_id);
    const what = `${t.title}${course ? `（${course}）` : ''}`;
    const time = t.due_time ? ` ${t.due_time}` : '';
    const eve = {
      key: `${t.id}:${t.due}:${t.due_time ?? ''}:eve`,
      at: jstMs(addDays(t.due, -1), NOTIFY_EVE),
      title: `締め切りは明日${time}`,
      body: what
    };
    const morning = {
      key: `${t.id}:${t.due}:${t.due_time ?? ''}:morning`,
      at: jstMs(t.due, NOTIFY_MORNING),
      title: `締め切りは今日${time}`,
      body: what
    };
    for (const n of [eve, morning]) {
      if (n === morning && t.due_time && t.due_time <= NOTIFY_MORNING) continue;
      if (n.at > now.getTime() - 60000 && n.at < dueMs(t)) out.push(n);
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** 知らせの id（iOS の通知は 32 ビットの整数）。key から決める */
export function notifyId(key) {
  let h = 2166136261;
  for (const ch of String(key)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 1) % 2000000000 || 1; // 正の数（0 は使わない）
}

// ---- 資料の本文から、締め切りらしい所を見つける ----

/** 締め切りを表す言葉（この近くの日付を締め切りとみなす） */
const DUE_WORDS = /締め?切り?|〆切|〆|期限|提出|期日|までに|迄|deadline|due/i;
/** 試験の日（締め切りではないが、予定として足せる） */
const EXAM_WORDS = /期末試験|中間試験|期末テスト|中間テスト|定期試験|試験日|筆記試験/;
const KIND_WORDS = [
  ['quiz', /小テスト|クイズ|確認テスト/],
  ['exam', /期末|中間|試験|テスト/],
  ['report', /レポート|課題|宿題|提出物|演習|ワークシート|リアクションペーパー|感想/]
];

/** 全角の数字・記号を半角に（日付を読むため） */
const half = (s) =>
  String(s)
    .normalize('NFKC')
    .replace(/[〜～]/g, '~');

/**
 * 1 行の中の日付と時刻。年がなければ base（'YYYY-MM-DD'）に近い年（base の 30 日前から 1 年の中）を選ぶ。
 * 戻り値：[{due, due_time, index}]（index は行の中の位置）
 */
export function datesIn(line, base) {
  const s = half(line);
  const out = [];
  const re =
    /(?:(20\d{2})\s*[年/.-]\s*)?(1[0-2]|0?[1-9])\s*(?:月|\/)\s*(3[01]|[12]\d|0?[1-9])\s*日?(?:\s*[(（]?[日月火水木金土](?:曜日?)?[)）]?)?(?:\s*[)）])?(?:\s*(?:の)?\s*(午前|午後)?\s*([01]?\d|2[0-4])\s*(?:[:：時])\s*([0-5]\d)?\s*分?|\s*(正午))?/g;
  for (const m of s.matchAll(re)) {
    // 「1/2」のような分数・ページの「p.3/10」・「図1/2」を避ける：年のない形は、前が数字・英字・図表の言葉でないこと
    const before = s[m.index - 1] ?? '';
    if (!m[1] && /[\d.a-z図表頁第]/i.test(before)) continue;
    const mo = Number(m[2]),
      d = Number(m[3]);
    let y = m[1] ? Number(m[1]) : null;
    if (!y) {
      const by = Number(base.slice(0, 4));
      // base の 30 日前より前になるなら翌年
      y = daysBetween(base, `${by}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`) < -30 ? by + 1 : by;
    }
    const due = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (!validDate(due)) continue;
    let time = null;
    if (m[7]) time = '12:00';
    else if (m[5] !== undefined) {
      let h = Number(m[5]);
      if (m[4] === '午後' && h < 12) h += 12;
      if (m[4] === '午前' && h === 12) h = 0;
      time = `${String(h).padStart(2, '0')}:${m[6] ?? '00'}`;
      if (time === '24:00') time = '23:59'; // 「24:00 まで」はその日の終わり
      if (!validTime(time)) time = null;
    }
    out.push({due, due_time: time, index: m.index, length: m[0].length});
  }
  return out;
}

/** 行から課題の名前を作る：日付・時刻・締め切りの言葉・記号を除いた残り。2 文字に満たなければ null */
function titleOf(line) {
  const t = half(line)
    .replace(
      /(?:20\d{2}\s*[年/.-]\s*)?(?:1[0-2]|0?[1-9])\s*(?:月|\/)\s*(?:3[01]|[12]\d|0?[1-9])\s*日?(?:\s*[(（]?[日月火水木金土](?:曜日?)?[)）]?)?/g,
      ' '
    )
    .replace(/(午前|午後)?\s*([01]?\d|2[0-3])\s*[:：時]\s*([0-5]\d)?\s*分?|正午/g, ' ')
    .replace(/(提出)?(締め?切り?|〆切|〆|期限|期日)(日)?|までに|まで|迄|deadline|due/gi, ' ')
    .replace(/[：:・、，,。.()（）［］[\]【】「」『』<>＜＞~\-－—*※●○◎◆■□▶→]+/g, ' ')
    // 「…に実施します」「…を行います」などの言い回しと、取り残された助詞を落とす
    .replace(/(に|で|を)?\s*(実施|行)(し|い)?(ます|る|う)?/g, ' ')
    .replace(/\s+[はにでをがのと]\s+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(^[はにでをがのと]\s|\s?[はにでをがのと]$)/g, '')
    .trim();
  const cut = t.length > 40 ? `${t.slice(0, 40)}…` : t;
  return cut.length >= 2 ? cut : null;
}

/** 候補の名前に使う、短い課題の名前（上にあるものほど先に見る）。どれもなければ種類の名前 */
const LABELS = [
  ['期末試験', /期末試験|期末テスト/],
  ['中間試験', /中間試験|中間テスト/],
  ['小テスト', /小テスト|確認テスト|クイズ/],
  ['期末レポート', /期末レポート/],
  ['中間レポート', /中間レポート/],
  ['レポート', /レポート/],
  ['リアクションペーパー', /リアクションペーパー|リアペ/],
  ['ワークシート', /ワークシート/],
  ['発表', /発表|プレゼン/],
  ['試験', /試験|テスト/],
  ['課題', /課題|宿題|提出物|演習/]
];

/** 文から短い課題の名前（「レポート」「小テスト」など） */
export function taskLabel(text, kind = 'report') {
  const t = half(text);
  return LABELS.find(([, re]) => re.test(t))?.[0] ?? KIND_LABEL[kind] ?? 'レポート';
}

/** 文の中の「第 N 回」の N（なければ null） */
export function roundIn(text) {
  const m = half(text).match(/第\s*(\d{1,2})\s*回/);
  return m ? Number(m[1]) : null;
}

/** LMS の名前に残った HTML の文字の参照（&amp; など）を戻す */
export const decodeEntities = (s) =>
  String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** 候補の名前：「授業名 第N回 課題の名前」（回が分からなければ「授業名 課題の名前」） */
export function taskTitle({course, round, label}) {
  const c = decodeEntities(course).replace(/\s+/g, ' ').trim();
  const name = c.length > 24 ? `${c.slice(0, 24)}…` : c;
  return [name, Number.isInteger(round) && round > 0 ? `第${round}回` : '', label]
    .filter(Boolean)
    .join(' ')
    .slice(0, TITLE_MAX);
}

/** 拾わない行：URL のある行・日付が 3 つ以上並ぶ行（表）・もう済んだことを書いた行 */
const NOT_TASK = /https?:\/\/|www\.|提出済|済み|完了/i;

/** 始まりの日（「12/15 から」「以降」）。締め切りではない */
const isStart = (s, d) => /^[^。]{0,6}?(から|より|以降)/.test(s.slice(d.index + d.length));

/**
 * ページの本文（[{page, text}]）から、締め切りらしい所を見つける。締め切りの言葉と日付が同じ行（か、すぐ次の行）にある所。
 * base：年のない日付を読む基準の日（ふつうは今日）。過ぎた日（base より前）は出さない。
 * 戻り値：[{title, due, due_time, kind, page, quote, key}]（key は同じ候補を 2 度出さないための印）
 */
export function findDeadlines(pages, {base = todayJst(), sha = ''} = {}) {
  const out = [];
  const seen = new Set();
  for (const {page, text} of pages ?? []) {
    const lines = String(text ?? '')
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    const used = new Set(); // 上の行（「提出期限」）が日付を使った行
    lines.forEach((line, i) => {
      if (used.has(i)) return;
      if (NOT_TASK.test(line) || datesIn(line, base).length >= 3) return;
      const exam = EXAM_WORDS.test(line);
      const dueWord = DUE_WORDS.test(line);
      // 締め切りの言葉だけの行（「提出期限」）のすぐ次の行に日付がある形も拾う
      const next = lines[i + 1] ?? '';
      const pairs =
        dueWord || exam
          ? datesIn(line, base)
          : DUE_WORDS.test(lines[i - 1] ?? '') && (lines[i - 1] ?? '').length <= 12
            ? datesIn(line, base)
            : [];
      let quote = line;
      if (!pairs.length && dueWord && next.length <= 30) {
        pairs.push(...datesIn(next, base));
        quote = `${line} ${next}`;
        if (pairs.length) used.add(i + 1);
      }
      // 始まりの日（「12/15 から提出できる」）は締め切りではない
      const hs = half(quote === line ? line : next);
      const ends = pairs.filter((p) => !isStart(hs, p));
      if (!ends.length) return;
      // 日付がいくつもあるときは最後のもの（「12/1 出題、12/15 締切」）
      const d = ends.at(-1);
      if (daysBetween(base, d.due) < 0 || daysBetween(base, d.due) > 366) return;
      const ctx = `${lines[i - 1] ?? ''} ${line}`;
      const kind = exam && !dueWord ? 'exam' : (KIND_WORDS.find(([, re]) => re.test(ctx))?.[0] ?? 'report');
      // 名前：この行から。日付と締め切りの言葉しかない行なら、課題らしい上の行（「レポート課題：…」）から。なければ種類の名前
      const prev = lines[i - 1] ?? '';
      const prevOk = prev && !datesIn(prev, base).length && KIND_WORDS.some(([, re]) => re.test(prev));
      const title = titleOf(line) ?? (prevOk ? titleOf(prev) : null) ?? KIND_LABEL[kind];
      const key = `${sha}:${page}:${d.due}:${title}`;
      if (seen.has(key)) return;
      seen.add(key);
      // 短い名前と回（候補の名前「授業名 第N回 レポート」に使う。task-suggest.js）。key は前と同じ作り方のまま（無視した候補を出し直さない）
      const label = taskLabel(prevOk ? `${line} ${prev}` : quote, kind);
      const round = roundIn(quote) ?? (prevOk ? roundIn(prev) : null);
      out.push({title, label, round, due: d.due, due_time: d.due_time, kind, page, quote: quote.slice(0, 120), key});
    });
  }
  return out;
}
