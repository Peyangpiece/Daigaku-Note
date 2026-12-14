// 時間割（SPEC §8.8。#/timetable）：今学期の授業と自分のフォルダを曜日・時限の表に。マスに教室と欠席の数。
// 下の一覧で、授業ごとに曜日・時限・教室・欠席できる回数を決める。授業の長さ（出席を聞く時刻）もここで選ぶ
import {esc, jaWrap, toast} from '../ui-kit.js';
import {reload} from '../store.js';
import {folderShown} from './folder.js';
import {limitInput, minutesOf, roomInput, summaryOf, todayOf} from './attendance.js';
import {MINUTES_CHOICES, classTime, termFor} from '../../shared/attendance.js';

const DAYS = ['月', '火', '水', '木', '金', '土'];

/** 時間割に置ける授業：今学期の授業（非表示を除く）と、いま出している自分のフォルダ */
export function timetableCourses(data) {
  return data.courses.filter(
    (c) => !c.hidden && (c.kind === 'folder' ? folderShown(c, data.currentTermId) : c.term_id === data.currentTermId)
  );
}

export function renderTimetable({data}) {
  const courses = timetableCourses(data);
  const term = (data.terms ?? []).find((t) => t.id === data.currentTermId) ?? null;
  const today = todayOf(data);
  const minutes = minutesOf(data);
  const days = DAYS.filter((d) => d !== '土' || courses.some((c) => c.weekday === '土'));
  const maxPeriod = Math.max(5, ...courses.map((c) => c.period ?? 0));
  const todayWd = '日月火水木金土'[new Date(`${today}T00:00:00Z`).getUTCDay()];
  const cell = (day, p) => {
    const here = courses.filter((c) => c.weekday === day && c.period === p);
    if (!here.length) return `<td class="tt-cell tt-cell--empty"></td>`;
    return `<td class="tt-cell">${here
      .map((c) => {
        const s = summaryOf(data, c);
        const warn = s && s.level !== 'ok' ? ` tt-class--${s.level}` : '';
        return `<button type="button" class="tt-class${warn}" data-action="open-course" data-id="${esc(c.id)}" style="--tt-color: var(--c${c.color ?? 1})">
            <span class="tt-class__name">${jaWrap(c.name)}</span>
            ${c.room ? `<span class="tt-class__room">${esc(c.room)}</span>` : ''}
            ${s ? `<span class="tt-class__att">欠席 ${s.absent}/${s.limit}</span>` : ''}
          </button>`;
      })
      .join('')}</td>`;
  };
  const periodHead = (p) => {
    const t = classTime(term, {period: p}, minutes);
    return `<th scope="row" class="tt-period"><span>${p}限</span>${t ? `<span class="tt-period__time">${t.start}<br>〜${t.end}</span>` : ''}</th>`;
  };
  const grid = `<div class="tt-wrap"><table class="tt">
      <thead><tr><th class="tt-corner"></th>${days.map((d) => `<th scope="col" class="${d === todayWd ? 'tt-today' : ''}">${d}</th>`).join('')}</tr></thead>
      <tbody>${Array.from({length: maxPeriod}, (_, i) => i + 1)
        .map((p) => `<tr>${periodHead(p)}${days.map((d) => cell(d, p)).join('')}</tr>`)
        .join('')}</tbody>
    </table></div>`;
  const noSlot = courses.filter((c) => !c.weekday || !c.period);
  const slotSelect = (c) => {
    const opts = [`<option value="">曜日を決めない</option>`];
    for (const d of DAYS)
      for (let p = 1; p <= 7; p++)
        opts.push(
          `<option value="${d}:${p}" ${c.weekday === d && c.period === p ? 'selected' : ''}>${d}曜 ${p}限</option>`
        );
    if (c.weekday && !c.period) opts.push(`<option value="${c.weekday}:" selected>${c.weekday}曜（時限なし）</option>`);
    return `<select class="input tt-slot" data-course-field="slot" data-course-id="${esc(c.id)}" aria-label="${esc(c.name)} の曜日と時限">${opts.join('')}</select>`;
  };
  const row = (c) => `<tr>
      <th scope="row" class="tt-list__name">${esc(c.name)}${c.kind === 'folder' ? ' <span class="muted">フォルダ</span>' : ''}</th>
      <td>${slotSelect(c)}</td>
      <td>${roomInput(c)}</td>
      <td>${limitInput(c, termFor(c, data.terms ?? [], today))}</td>
    </tr>`;
  const sorted = courses
    .slice()
    .sort(
      (a, b) =>
        (a.weekday ? DAYS.indexOf(a.weekday) : 9) - (b.weekday ? DAYS.indexOf(b.weekday) : 9) ||
        (a.period ?? 9) - (b.period ?? 9)
    );
  return `
    <nav class="page-nav"><button class="btn-back" data-action="nav" data-route="/">ホーム</button>
      <h2>時間割 <span class="muted">${term ? `${esc(String(term.year))} ${esc(term.label)}` : ''}</span></h2></nav>
    ${courses.length ? grid : '<div class="card"><p>今学期の授業・フォルダがありません。ホームでフォルダを作るか、LMS とつなぐと時間割に置けます。</p></div>'}
    ${!term ? '<p class="muted">学期がないので、授業日と出席を数えられません（設定 → 授業と資料 → 学期）。</p>' : !term.periods_json ? '<p class="muted">時限の開始時刻がまだありません。設定 → 授業と資料 → 学期 で選ぶと、表に時刻が出て、授業のあとに出席を聞けます。</p>' : ''}
    ${noSlot.length ? `<p class="muted">曜日・時限を決めていない授業が ${noSlot.length} あります（下の一覧で決められます）。</p>` : ''}
    ${
      courses.length
        ? `<section class="card tt-setup" aria-labelledby="tt-setup-title">
      <h2 class="home-sec" id="tt-setup-title">授業の曜日・時限・教室</h2>
      <p class="muted">欠席できる回数は、空なら学期の回数の 3 分の 1 未満です。超えそうになるとホーム・授業の画面と知らせで伝えます。</p>
      <div class="tt-list-wrap"><table class="tt-list"><thead><tr><th>授業</th><th>曜日・時限</th><th>教室</th><th>欠席できる回数</th></tr></thead>
        <tbody>${sorted.map(row).join('')}</tbody></table></div>
      <label class="tt-minutes">授業の長さ（このあとに出席を聞きます）
        <select class="input" data-class-minutes>${MINUTES_CHOICES.map((m) => `<option value="${m}" ${m === minutes ? 'selected' : ''}>${m} 分</option>`).join('')}</select></label>
    </section>`
        : ''
    }`;
}

// 授業の長さ
document.addEventListener('change', async (e) => {
  const el = e.target.closest?.('[data-class-minutes]');
  if (!el) return;
  const r = await window.daigaku['settings.update']({patch: {classMinutes: Number(el.value)}});
  if (r?.error) {
    toast('授業の長さを変えられませんでした');
    return;
  }
  await reload();
});
