// IPC の窓口：学期・授業・回（term.*・course.update・round.add・round.update）。index.js が register を呼ぶ（SPEC §12・DESIGN-M0 §4）
import {dialog} from 'electron';
import {LIMIT_MAX, PERIOD_COUNT, ROOM_MAX, cleanPeriods} from '../../shared/attendance.js';
import {TEACHER_MAX} from '../../shared/course-catalog.js';
import {promises as fsp} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {renameCourse} from '../folders.js';
import {addRound, layoutColumns, removeRound, mergeAutoTerms, removeTerm, saveTerm, syncRoundDates} from '../terms.js';
import {parseCalendar} from '../../shared/calendar.js';
import {validExamDate} from '../../shared/exam.js';
import {calendarText} from '../calendar-pdf.js';
import {str, id, bad} from './common.js';

const CALENDAR_MAX = 50 * 1024 * 1024;

export function register({handle, ctx, repo, files, getWindow}) {
  // 決めた時間割の型を、同じ大学の人の既定として送る（v0.43.0。大学のサイトを決め、共有をオンにしているときだけ。失敗しても何もしない）
  const shareLayout = (row) => {
    if (!row?.days) return;
    const parse = (j) => {
      try {
        return j ? JSON.parse(j) : null;
      } catch {
        return null;
      }
    };
    void ctx.catalog
      ?.submitLayout({
        days: row.days,
        count: row.period_count ?? 5,
        starts: parse(row.periods_json),
        ends: parse(row.period_ends_json)
      })
      .catch(() => {});
  };
  // 学期の保存（main/terms.js）。term.id があればその学期を直す（学期名・年度を変えても同じ学期のまま）
  handle('term.save', async ({term}) => {
    const input = {...(term ?? {}), id: typeof term?.id === 'string' && /^[\w-]{1,40}$/.test(term.id) ? term.id : null};
    const row = await saveTerm({repo, rootDir: ctx.rootDir()}, input);
    shareLayout(row);
    // LMS をつなぐ前に作った仮の学期が同じ時期にあれば、授業・フォルダとパソコンのフォルダをこの学期へまとめる
    await mergeAutoTerms({repo, rootDir: ctx.rootDir()}, row);
    // この学期の授業の回の日付を、学年暦・期間・回数にそろえる
    const redated = syncRoundDates(repo, row.id);
    return {ok: true, term: row, redated};
  });

  // 時間割の型だけを変える（v0.43.0。時間割の画面の「時間割の設定」）：授業の曜日・何限まで・各時限の始まりと終わり。
  // ほかの学期の値（期間・学年暦など）は変えない
  handle('term.layout', ({termId, days, periodCount, periods, periodEnds}) => {
    const tid = typeof termId === 'string' && /^[\w-]{1,40}$/.test(termId) ? termId : bad('学期が不正です');
    const term = repo.get('term', tid) ?? bad('学期が見つかりません');
    if (![5, 6].includes(Number(days))) bad('授業の曜日を選んでください');
    const n = Number(periodCount);
    if (!Number.isInteger(n) || n < 1 || n > PERIOD_COUNT) bad(`何限までは 1〜${PERIOD_COUNT} から選んでください`);
    // 何限までより後の時限の時刻は捨てる
    const within = (p) =>
      p && typeof p === 'object' ? Object.fromEntries(Object.entries(p).filter(([k]) => Number(k) <= n)) : null;
    const starts = cleanPeriods(within(periods));
    const row = repo.upsertTerm({
      ...term,
      periods_json: starts ? JSON.stringify(starts) : null,
      ...layoutColumns({days, periodCount: n, periodEnds: within(periodEnds)}, starts, term)
    });
    shareLayout(row);
    return {ok: true, term: row};
  });

  // 学年暦のファイル（PDF・Word・テキスト）から休講日・振替授業日・授業回を読み取る（shared/calendar.js の決まり。AI には送らない）。
  // 保存はしない：画面で確かめてから term.save で入れる
  handle('term.readCalendar', async ({year}) => {
    const win = getWindow();
    const opts = {
      title: '学年暦のファイルを選ぶ',
      properties: ['openFile'],
      filters: [{name: '学年暦（PDF・Word・テキスト）', extensions: ['pdf', 'docx', 'txt', 'md']}]
    };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths?.[0]) return {ok: false};
    return readCalendarFile(r.filePaths[0], year);
  });
  const readCalendarFile = async (file, year, name = path.basename(file)) => {
    const stat = await fsp.stat(file);
    if (stat.size > CALENDAR_MAX) bad('ファイルが大きすぎます（50MB まで）');
    let text;
    try {
      text = await calendarText(file); // PDF は灰色のます目（休講）に印を付ける
    } catch (e) {
      bad(`ファイルから文字を取れませんでした：${String(e?.message ?? e).slice(0, 120)}`);
    }
    if (!text.trim())
      bad('文字のないファイルです（画像だけの PDF は読めません。文字の入った PDF か、テキストにしてください）');
    const y = Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null;
    return {ok: true, file: name, ...parseCalendar(text, {year: y ?? undefined})};
  };
  // iPad（パソコンと同じ画面。docs/MOBILE.md §8）：iPad で選んだファイルの中身を受け、一時ファイルにして同じように読む
  ctx.readCalendarData = async ({year, name, bytes}) => {
    const base = path.basename(str(name, 255) ?? bad('ファイル名が不正です'));
    const ext = path.extname(base).toLowerCase();
    if (!['.pdf', '.docx', '.txt', '.md'].includes(ext)) bad('学年暦は PDF・Word・テキストのファイルにしてください');
    if (!(bytes instanceof Uint8Array)) bad('ファイルの中身が不正です');
    if (bytes.length > CALENDAR_MAX) bad('ファイルが大きすぎます（50MB まで）');
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'palette-cal-'));
    const file = path.join(dir, `calendar${ext}`);
    try {
      await fsp.writeFile(file, bytes);
      return await readCalendarFile(file, year, base);
    } finally {
      await fsp.rm(dir, {recursive: true, force: true}).catch(() => {});
    }
  };

  handle('term.remove', ({termId}) => {
    removeTerm(repo, typeof termId === 'string' ? termId : '');
    return {ok: true};
  });

  handle('course.update', async ({courseId, patch}) => {
    const cid = id(courseId) ?? bad('この授業は見つかりませんでした');
    const allowed = {};
    if (Number.isInteger(patch.color) && patch.color >= 1 && patch.color <= 8) allowed.color = patch.color;
    if (['plain', 'stripe', 'dot'].includes(patch.tape_pattern)) allowed.tape_pattern = patch.tape_pattern;
    if (typeof patch.hidden === 'boolean') allowed.hidden = patch.hidden ? 1 : 0;
    if (typeof patch.sync_enabled === 'boolean') {
      allowed.sync_enabled = patch.sync_enabled ? 1 : 0;
      allowed.lms_missing = 0; // 本人が決めた（LMS に戻ってきても、勝手に同期を戻さない）
    }
    if (Number.isInteger(patch.sort_order)) allowed.sort_order = patch.sort_order;
    if (patch.weekday !== undefined) {
      if (patch.weekday && !'月火水木金土日'.includes(patch.weekday)) bad('曜日が不正です');
      allowed.weekday = patch.weekday || null;
      allowed.period = Number.isInteger(patch.period) && patch.period >= 1 && patch.period <= 7 ? patch.period : null;
      allowed.weekday_from = 'user';
    }
    // 時間割（SPEC §8.8）：教室と、欠席できる回数（null は既定の 3 分の 1 未満）
    if (patch.room !== undefined) allowed.room = (str(patch.room, 200) ?? '').trim().slice(0, ROOM_MAX) || null;
    // 担当教員（SPEC §8.9）
    if (patch.teacher !== undefined)
      allowed.teacher = (str(patch.teacher, 200) ?? '').trim().slice(0, TEACHER_MAX) || null;
    // 試験日（v0.44.1。shared/exam.js）：YYYY-MM-DD か、空（消す）
    if (patch.exam_date !== undefined) {
      if (patch.exam_date && !validExamDate(patch.exam_date)) bad('試験日が不正です');
      allowed.exam_date = patch.exam_date || null;
    }
    if (patch.absence_limit !== undefined) {
      const n = patch.absence_limit;
      if (n !== null && !(Number.isInteger(n) && n >= 0 && n <= LIMIT_MAX))
        bad(`欠席できる回数は 0〜${LIMIT_MAX} 回です`);
      allowed.absence_limit = n;
    }
    if (patch.font && typeof patch.font === 'object') allowed.font_json = JSON.stringify(patch.font);
    if (patch.quiz && typeof patch.quiz === 'object') allowed.quiz_json = JSON.stringify(patch.quiz);
    // 名前を変えられるのは、LMS を使わない授業（手動でつくった授業）だけ。LMS の授業名は同期で LMS に合わせる
    if (patch.name !== undefined) {
      const conn = repo.get('connection', repo.get('course', cid)?.connection_id);
      if (conn?.kind !== 'manual') bad('LMS の授業の名前は変えられません');
      const name = (str(patch.name, 200) ?? '').trim().slice(0, 80) || bad('名前を入れてください');
      await renameCourse({repo, courseDir: (t, c) => files.courseDir(t, c)}, cid, name); // パソコンの授業フォルダの名前も変える
    }
    const course = repo.updateCourse(cid, allowed);
    if (allowed.weekday) syncRoundDates(repo, course.term_id); // 曜日を変えたら回の日付もその曜日の授業回に
    if ('weekday' in allowed || 'absence_limit' in allowed) ctx.onAttendanceChanged?.(); // 出席を聞く知らせを組み直す
    // 同じ大学の授業の候補（SPEC §8.9）：教室・担当教員・名前を変えたら、その組を送る（待たない）
    if ('room' in allowed || 'teacher' in allowed || patch.name !== undefined) void ctx.catalog?.submit(course);
    return {course};
  });

  // 付箋（回）を足す：授業の画面の「＋ 付箋」。番号は今ある回の次、題は title（空なら番号だけ）。日付は今日にして、
  // 今週の付箋として並ぶようにする（曜日を決めた授業は、学期の設定を変えたときに学期の授業回の日付へそろう）。
  // パソコンの授業フォルダの中に、回のフォルダ（第NN回_題）も作る。自分のフォルダ（下のフォルダが付箋）には使わない
  handle('round.add', async ({courseId, title}) => {
    const cid = id(courseId) ?? bad('この授業は見つかりませんでした');
    return {round: await addRound({repo, files}, cid, str(title, 200) ?? '')};
  });

  // 自分で足した付箋（回）を消す（中の資料は「振り分け前」へ）
  handle('round.remove', async ({roundId}) => {
    const rid = id(roundId) ?? bad('付箋が不正です');
    try {
      return {ok: true, ...(await removeRound({repo, files}, rid))};
    } catch (e) {
      bad(e.message);
    }
  });

  // 回の名前（付箋の題）：自分で変える。空なら LMS の題に戻す
  handle('round.update', ({roundId, title}) => {
    const rid = id(roundId) ?? bad('回が不正です');
    if (!repo.get('round', rid)) bad('回がありません');
    return {round: repo.updateRound(rid, {title_user: (str(title, 200) ?? '').trim().slice(0, 80) || null})};
  });
}
