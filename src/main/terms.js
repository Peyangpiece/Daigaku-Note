// 学期の保存（SPEC §6.14・§12.2）。設定 → 授業と資料 → 学期 とセットアップの手順 4 から呼ぶ。
// 学期の id は作ったときに決めたまま変えない（学期名・年度を変えても同じ学期のまま。授業はその学期に付いたまま）。
// 年度か学期名を変えたら、パソコンの学期フォルダ（<保存先>/<西暦>_<学期名>）の名前も変え、
// その中の資料の記録（material.path）と自分のフォルダの場所（course.dir）を新しい名前に合わせる
import path from 'node:path';
import {promises as fsp} from 'node:fs';
import {defaultTermDates, termFolder, termId, termRoundDates} from '../shared/term.js';
import {cleanCalendar, cleanClassDates} from '../shared/calendar.js';
import {PERIOD_PRESETS, presetTimes, todayJst} from '../shared/schedule.js';
import {PERIOD_COUNT, cleanEnds, cleanPeriods} from '../shared/attendance.js';
import {roundFolderName} from '../shared/naming.js';

export const ROUNDS = [15, 14, 8, 7];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const err = (m) => new Error(m);

/** 学期名：前後の空白を取り、制御文字を除く。1〜20 文字 */
export function cleanLabel(v) {
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim() : '';
  if (!s) throw err('学期名を入れてください');
  if (s.length > 20) throw err('学期名は 20 文字までにしてください');
  return s;
}

/** 新しい学期の id：年度と学期名からの鍵（2026-fall など）。もう使われていれば -2、-3… を付ける */
export function newTermId(year, label, taken) {
  const base = termId(year, label);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * 学期を保存する。input.id があればその学期を直す（なければ新しく足す）。戻りは term 行。
 * rootDir は資料の保存先（学期フォルダの親）
 */
export async function saveTerm({repo, rootDir}, input) {
  const label = cleanLabel(input?.label);
  const year = Number(input?.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw err('年度が不正です');
  const d = defaultTermDates(label, year);
  const start = DATE.test(input.start ?? '') ? input.start : d.start;
  const end = DATE.test(input.end ?? '') ? input.end : d.end;
  if (start >= end) throw err('終了日は開始日より後にしてください');
  const rounds =
    Number.isInteger(Number(input.rounds)) && Number(input.rounds) >= 1 && Number(input.rounds) <= 30
      ? Number(input.rounds)
      : 15;
  const periods =
    input.preset && PERIOD_PRESETS[input.preset] ? PERIOD_PRESETS[input.preset] : cleanPeriods(input.periods);
  // 学年暦：休講日（日付の配列）と振替授業日（{date, weekday}）。形の悪いものは捨てる
  const {holidays, swaps} = cleanCalendar({holidays: input.holidays, swaps: input.swaps});
  // 学年暦の授業回（曜日ごとの第 1 回〜最終回の日）。あれば回の日付はこれをそのまま使う
  const classDates = cleanClassDates(input.classDates);

  const terms = repo.listTerms();
  const folder = termFolder(year, label);
  let current = input.id ? (terms.find((t) => t.id === input.id) ?? null) : null;
  if (input.id && !current) throw err('学期が見つかりません。画面を開き直してください');
  // 新しく足すとき、同じ年度・学期名の学期がもうあれば、その学期を直す（仮の学期や、セットアップのやり直し）
  if (!current) current = terms.find((t) => t.folder === folder) ?? null;
  // 直すとき、学期フォルダの名前がほかの学期とぶつからないように（同じ年度・同じ学期名の学期は 1 つ）
  const clash = terms.find((t) => t.id !== current?.id && t.folder === folder);
  if (clash) throw err(`${year} ${label} の学期はもうあります。その学期を選んで直してください`);

  const id = current?.id ?? newTermId(year, label, new Set(terms.map((t) => t.id)));
  if (current && current.folder !== folder) await moveTermFolder({repo, rootDir}, current.folder, folder);
  return repo.upsertTerm({
    id,
    label,
    year,
    folder,
    start_date: start,
    end_date: end,
    rounds,
    holidays_json: JSON.stringify(holidays),
    swaps_json: JSON.stringify(swaps),
    class_dates_json: Object.keys(classDates).length ? JSON.stringify(classDates) : null,
    periods_json: periods ? JSON.stringify(periods) : null,
    source: 'user',
    // 型（preset）を選んだときは、終わりの時刻も型から
    ...layoutColumns(
      input.preset && PERIOD_PRESETS[input.preset] && input.periodEnds === undefined
        ? {...input, periodEnds: presetTimes(input.preset).ends}
        : input,
      periods,
      current
    )
  });
}

/**
 * 時間割の型の列（v0.43.0。migrations/0021）：授業の曜日（5・6）・何限まで（1〜7）・各時限の終わりの時刻。
 * 入力にないものは、いまの学期の値を引き継ぐ（新しい学期は、決めていない＝空）
 */
export function layoutColumns(input, periods, current = null) {
  const days = [5, 6].includes(Number(input.days)) ? Number(input.days) : (current?.days ?? null);
  const n = Number(input.periodCount);
  const count = Number.isInteger(n) && n >= 1 && n <= PERIOD_COUNT ? n : (current?.period_count ?? null);
  const ends =
    input.periodEnds !== undefined
      ? cleanEnds(input.periodEnds, periods)
      : cleanEnds(parseJson(current?.period_ends_json), periods);
  return {days, period_count: count, period_ends_json: ends ? JSON.stringify(ends) : null};
}
const parseJson = (json) => {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
};

/**
 * 授業の回の日付を、学期の設定（学年暦の授業回・休講日・振替授業日・期間）にそろえる（shared/term.js の termRoundDates）。
 * 回の日付は LMS から来ない（どのコネクタも返さない）ので、いつもアプリの計算どおりにする。
 * 学期を保存したとき・授業の曜日を変えたとき・起動したときに呼ぶ。termId を省けば全学期。戻りは変えた回の数
 */
export function syncRoundDates(repo, termId = null) {
  let changed = 0;
  for (const term of repo.listTerms()) {
    if (termId && term.id !== termId) continue;
    for (const course of repo.listCourses({termId: term.id})) {
      if (!course.weekday) continue;
      const dates = termRoundDates(term, course.weekday);
      for (const r of repo.listRounds(course.id)) {
        if (r.number < 1) continue;
        const next = dates[r.number - 1] ?? null;
        if (r.date === next) continue;
        repo.updateRound(r.id, {date: next});
        changed++;
      }
    }
  }
  return changed;
}

/**
 * 学期を消す。授業・フォルダが 1 つもない学期だけ（前の版で、学期名を変えたつもりが別の学期として増えてしまったものを片付けるため）。
 * 最後の 1 つは消さない
 */
export function removeTerm(repo, id) {
  const terms = repo.listTerms();
  if (!terms.some((t) => t.id === id)) throw err('学期が見つかりません');
  if (terms.length <= 1) throw err('最後の学期は消せません');
  const n = repo.db.prepare('SELECT COUNT(*) c FROM course WHERE term_id = ?').get(id).c;
  if (n) throw err(`この学期には授業・フォルダが ${n} 件あるので消せません`);
  repo.remove('term', id);
}

/**
 * 学期フォルダの名前を変える（保存先の中のまま）。フォルダがまだなければ記録だけ変える。
 * 資料の記録と自分のフォルダの場所の、古いフォルダの下を指す部分を新しい名前に置きかえる
 */
export async function moveTermFolder({repo, rootDir}, fromName, toName) {
  const root = path.resolve(rootDir);
  const from = path.join(root, fromName);
  const to = path.join(root, toName);
  if (from === to) return;
  await moveDir(from, to);
  const a = from + path.sep;
  const b = to + path.sep;
  repo.transaction(() => {
    repo.db
      .prepare('UPDATE material SET path = ? || substr(path, ?) WHERE substr(path, 1, ?) = ?')
      .run(b, a.length + 1, a.length, a);
    repo.db.prepare('UPDATE course SET dir = ? WHERE dir = ?').run(to, from);
    repo.db
      .prepare('UPDATE course SET dir = ? || substr(dir, ?) WHERE substr(dir, 1, ?) = ?')
      .run(b, a.length + 1, a.length, a);
  });
}

const exists = (p) => fsp.stat(p).catch(() => null);

/**
 * フォルダ from を to へ移す。to がなければ名前を変えるだけ。to がもうあれば中身を 1 つずつ移して合わせる
 * （同じ名前のフォルダはその中で合わせる。同じ名前のファイルがあれば止める）。空になった from は消す。
 * 大文字・小文字だけの違いは Mac・Windows では同じ名前なので、そのまま名前を変える
 */
export async function moveDir(from, to) {
  const src = await exists(from);
  if (!src) return;
  if (!src.isDirectory()) throw err('パソコンのフォルダが見つかりません');
  const dst = await exists(to);
  if (!dst || from.toLowerCase() === to.toLowerCase()) return fsp.rename(from, to);
  if (!dst.isDirectory()) throw err(`「${path.basename(to)}」という名前のファイルがあるので、フォルダを移せません`);
  for (const name of await fsp.readdir(from)) {
    const a = path.join(from, name),
      b = path.join(to, name);
    const there = await exists(b);
    if (!there) await fsp.rename(a, b);
    else if (there.isDirectory() && (await fsp.stat(a)).isDirectory()) await moveDir(a, b);
    else throw err(`「${path.basename(to)}」の中に同じ名前の「${name}」があるので、移せません`);
  }
  await fsp.rmdir(from).catch(() => {});
}

/**
 * 仮の学期（LMS をつなぐ前に自動で作った学期）を、時期の重なる学期 row へまとめる。
 * 授業・フォルダを row に付け替え、パソコンの仮の学期フォルダの中身も row の学期フォルダへ移す
 */
export async function mergeAutoTerms({repo, rootDir}, row) {
  for (const t of repo.listTerms()) {
    if (t.source !== 'auto' || t.id === row.id || !(t.start_date <= row.end_date && row.start_date <= t.end_date))
      continue;
    // 同じ名前の授業フォルダが両方の学期にあれば、まとめずに知らせる（上書きしない）
    const names = new Set(repo.listCourses({termId: row.id}).map((c) => c.folder_name));
    const same = repo.listCourses({termId: t.id}).find((c) => names.has(c.folder_name));
    if (same)
      throw err(
        `「${same.folder_name}」が ${t.label} と ${row.label} の両方にあるので、学期をまとめられません。どちらかの名前を変えてください`
      );
    if (t.folder !== row.folder) await moveTermFolder({repo, rootDir}, t.folder, row.folder);
    repo.transaction(() => {
      for (const c of repo.listCourses({termId: t.id})) repo.updateCourse(c.id, {term_id: row.id});
      repo.remove('term', t.id);
    });
  }
}

/**
 * 付箋（回）を足す：授業の画面の「＋ 付箋」。番号は今ある回の次、題は title（空なら番号だけ）。日付は今日にして、
 * 今週の付箋として並ぶようにする（曜日を決めた授業は、学期の設定を変えたときに学期の授業回の日付へそろう）。
 * パソコンの授業フォルダの中に、回のフォルダ（第NN回_題）も作る。自分のフォルダ（下のフォルダが付箋）には使わない
 */
export async function addRound({repo, files}, courseId, title = '', today = todayJst()) {
  const course = repo.get('course', courseId);
  if (!course) throw new Error('この授業は見つかりませんでした');
  if (course.kind === 'folder') throw new Error('フォルダの付箋は、中のフォルダごとに並びます');
  const rounds = repo.listRounds(courseId);
  const number = rounds.reduce((n, r) => Math.max(n, r.number), 0) + 1;
  if (number > 99) throw new Error('付箋はこれ以上足せません（99 回まで）');
  const clean = String(title ?? '')
    .trim()
    .slice(0, 80);
  const round = repo.createRound({
    course_id: courseId,
    number,
    title: null,
    title_user: clean || null,
    folder_name: roundFolderName(
      number,
      clean,
      rounds.map((r) => r.folder_name)
    ),
    date: today,
    user_made: 1
  });
  const term = repo.get('term', course.term_id);
  if (term && files) await fsp.mkdir(files.roundDir(term, course, round), {recursive: true}).catch(() => {});
  return round;
}

/**
 * 自分で足した付箋（回）を消す。LMS の回は消さない（次の同期でまた出てくるため）。クイズのある付箋は消さない
 * （問題・答えの記録まで消えてしまうため）。中の資料・ノートは「振り分け前」へ移し（ファイルも移す）、
 * 空になった回のフォルダは片付ける。戻りは {moved: 移した資料の数}
 */
export async function removeRound({repo, files}, roundId) {
  const round = repo.get('round', roundId);
  if (!round) throw new Error('付箋が見つかりませんでした');
  if (!round.user_made) throw new Error('LMS の回の付箋は消せません（自分で足した付箋だけ消せます）');
  const db = repo.db;
  if (db.prepare('SELECT 1 FROM quiz WHERE round_id = ? LIMIT 1').get(round.id))
    throw new Error('クイズのある付箋は消せません');
  const course = repo.get('course', round.course_id);
  const term = repo.get('term', course.term_id);
  let moved = 0;
  for (const m of repo.listMaterials(course.id).filter((x) => x.round_id === round.id)) {
    if (m.status === 'ok' && term && files) {
      await files.relocate({term, course, material: m, round: null});
      moved++;
    } else repo.updateMaterial(m.id, {round_id: null});
  }
  repo.transaction(() => {
    db.prepare('DELETE FROM round_note WHERE round_id = ?').run(round.id);
    db.prepare('DELETE FROM round WHERE id = ?').run(round.id);
  });
  // 空の回のフォルダだけ片付ける（ほかのアプリで入れたファイルが残っていれば、フォルダは消さない）
  if (term && files) await fsp.rmdir(files.roundDir(term, course, round)).catch(() => {});
  return {moved};
}
