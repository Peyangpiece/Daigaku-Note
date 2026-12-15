// 時間割（SPEC §8.8。#/timetable）：今学期の授業と自分のフォルダを曜日・時限の表に。マスに教室と欠席の数。
// 授業のマス（曜日・時限が未定の授業は表の下の札）を押すと、その授業の曜日・時限・教室・欠席できる回数を入れる窓が開く。
// 授業の長さ（出席を聞く時刻）は 設定 → 学期 で選ぶ（views/term.js）
import {esc, jaWrap, toast} from '../ui-kit.js';
import {navigate, reload, state} from '../store.js';
import {folderShown} from './folder.js';
import {limitInput, minutesOf, roomInput, summaryOf, todayOf} from './attendance.js';
import {classTime, termFor} from '../../shared/attendance.js';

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
        return `<button type="button" class="tt-class${warn}" data-tt-edit="${esc(c.id)}" aria-haspopup="dialog" title="${esc(c.name)} の情報を入れる" style="--tt-color: var(--c${c.color ?? 1})">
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
  const unplaced = noSlot.length
    ? `<section class="tt-unplaced" aria-labelledby="tt-unplaced-title">
      <h3 class="home-sec" id="tt-unplaced-title">曜日・時限が未定の授業 <span class="muted">押して決める</span></h3>
      <div class="tt-unplaced__list">${noSlot
        .map(
          (c) =>
            `<button type="button" class="tt-chip" data-tt-edit="${esc(c.id)}" aria-haspopup="dialog" style="--tt-color: var(--c${c.color ?? 1})">${esc(c.name)}${c.weekday ? ` <span class="muted">${esc(c.weekday)}曜</span>` : ''}</button>`
        )
        .join('')}</div>
    </section>`
    : '';
  return `
    <nav class="page-nav"><button class="btn-back" data-action="nav" data-route="/">ホーム</button>
      <h2>時間割 <span class="muted">${term ? `${esc(String(term.year))} ${esc(term.label)}` : ''}</span></h2></nav>
    ${courses.length ? grid : '<div class="card"><p>今学期の授業・フォルダがありません。ホームでフォルダを作るか、LMS とつなぐと時間割に置けます。</p></div>'}
    ${!term ? '<p class="muted">学期がないので、授業日と出席を数えられません（設定 → 授業と資料 → 学期）。</p>' : !term.periods_json ? '<p class="muted">時限の開始時刻がまだありません。設定 → 授業と資料 → 学期 で選ぶと、表に時刻が出て、授業のあとに出席を聞けます。</p>' : ''}
    ${courses.length ? '<p class="muted tt-hint">授業を押すと、曜日・時限・教室・欠席できる回数を入れられます。</p>' : ''}
    ${unplaced}`;
}

/** 曜日・時限の選択肢（「決めない」と、曜日だけ決まっている授業の今の値も） */
function slotSelect(c) {
  const opts = [`<option value="">曜日を決めない</option>`];
  for (const d of DAYS)
    for (let p = 1; p <= 7; p++)
      opts.push(
        `<option value="${d}:${p}" ${c.weekday === d && c.period === p ? 'selected' : ''}>${d}曜 ${p}限</option>`
      );
  if (c.weekday && !c.period) opts.push(`<option value="${c.weekday}:" selected>${c.weekday}曜（時限なし）</option>`);
  return `<select class="input tt-slot" name="tt-slot">${opts.join('')}</select>`;
}

/** 授業の情報を入れる窓。保存で course.update にまとめて渡す。「授業を開く」で授業の画面へ */
export function openCourseEditor(courseId) {
  const data = state.data;
  const c = data?.courses.find((x) => x.id === courseId);
  if (!c) return;
  const term = termFor(c, data.terms ?? [], todayOf(data));
  const d = document.createElement('dialog');
  d.className = 'confirm-dialog tt-edit';
  d.setAttribute('aria-labelledby', 'tt-edit-title');
  d.innerHTML = `<form method="dialog">
      <h3 id="tt-edit-title" class="tt-edit__title" style="--tt-color: var(--c${c.color ?? 1})">${esc(c.name)}</h3>
      <label>曜日・時限${slotSelect(c)}</label>
      <label>教室${roomInput(c)}</label>
      <label>欠席できる回数${limitInput(c, term)}
        <span class="muted tt-edit__note">空なら学期の回数の 3 分の 1 未満。超えそうになるとホーム・授業の画面と知らせで伝えます。</span></label>
      <div class="confirm-dialog__foot tt-edit__foot">
        <button type="button" class="btn btn--quiet tt-edit__open">授業を開く</button>
        <button type="submit" class="btn" value="cancel" formnovalidate>キャンセル</button>
        <button type="submit" class="btn btn--primary" value="ok">保存</button>
      </div>
    </form>`;
  const f = d.querySelector('form');
  const field = (name) => f.elements.namedItem(name);
  d.querySelector('.tt-edit__open').onclick = () => {
    d.close('cancel');
    navigate(`/course/${c.id}`);
  };
  // 開いたまま画面を移ったら（戻るなど）閉じる。保存はしない
  const leave = new AbortController();
  window.addEventListener('hashchange', () => d.close('cancel'), {signal: leave.signal});
  d.addEventListener('close', async () => {
    leave.abort();
    d.remove();
    if (d.returnValue !== 'ok') return;
    const [weekday, period] = field('tt-slot').value.split(':');
    const patch = {
      weekday: weekday || '',
      period: period ? Number(period) : null,
      room: field('room').value,
      absence_limit: field('limit').value === '' ? null : Number(field('limit').value)
    };
    const r = await window.daigaku['course.update']({courseId: c.id, patch});
    if (r?.error) return toast(r.error, {error: true});
    await reload();
  });
  document.body.append(d);
  d.showModal();
  field('tt-slot').focus();
}

document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-tt-edit]');
  if (b) openCourseEditor(b.dataset.ttEdit);
});
