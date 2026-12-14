// 出席（SPEC §8.8）：ホームの「今日の出席」、授業の画面の出席の欄、出席を付けるボタン。時間割の表は views/timetable.js。
// 出席は自分で付ける記録（data.attendance）。授業日・欠席の上限は shared/attendance.js で数える
import {esc, toast} from '../ui-kit.js';
import {reload, state} from '../store.js';
import {
  STATUSES,
  STATUS_LABEL,
  classTime,
  limitText,
  summarize,
  termFor,
  DEFAULT_MINUTES,
  LIMIT_MAX,
  ROOM_MAX,
  defaultLimit
} from '../../shared/attendance.js';
import {todayJst} from '../../shared/schedule.js';

const api = window.daigaku;
const WD = '日月火水木金土';

export const todayOf = (data) => data.today ?? todayJst();
export const minutesOf = (data) => data.settings?.classMinutes ?? DEFAULT_MINUTES;

/** その授業の出席のまとめ（学期がなければ null） */
export function summaryOf(data, course) {
  const today = todayOf(data);
  const term = termFor(course, data.terms ?? [], today);
  if (!term) return null;
  return {term, ...summarize(course, term, data.attendance ?? [], today)};
}

const fmtDate = (d) => {
  const [, m, day] = d.split('-').map(Number);
  return `${m}/${day}（${WD[new Date(`${d}T00:00:00Z`).getUTCDay()]}）`;
};

/** 出席・遅刻・欠席・休講のボタン（押してあるものをもう 1 度押すと外す） */
export function statusButtons(course, date, current, {label = ''} = {}) {
  return `<span class="att-buttons" role="group" aria-label="${esc(label || `${course.name} ${fmtDate(date)} の出席`)}">${STATUSES.map(
    (s) =>
      `<button type="button" class="att-btn att-btn--${s}" data-att-course="${esc(course.id)}" data-att-date="${esc(date)}" data-att-status="${s}" aria-pressed="${current === s}">${STATUS_LABEL[s]}</button>`
  ).join('')}</span>`;
}

/** ホームの「今日の出席」：今日が授業日の授業（時限の順）。今日の授業がなければ出さない */
export function todayAttendance(data, courses) {
  const today = todayOf(data);
  const list = courses
    .map((c) => ({c, s: summaryOf(data, c)}))
    .filter(({s}) => s?.dates.includes(today))
    .sort((a, b) => (a.c.period ?? 99) - (b.c.period ?? 99));
  if (!list.length) return '';
  const row = ({c, s}) => {
    const time = classTime(s.term, c, minutesOf(data));
    const warn = limitText(s);
    return `<li class="att-today__item">
        <span class="att-today__name"><button type="button" class="link" data-action="open-course" data-id="${esc(c.id)}">${esc(c.name)}</button>
          <span class="muted">${c.period ? `${c.period}限` : ''}${time ? ` ${time.start}〜${time.end}` : ''}${c.room ? `・${esc(c.room)}` : ''}</span>
          ${warn ? `<span class="att-warn att-warn--${s.level}">${esc(warn)}</span>` : ''}</span>
        ${statusButtons(c, today, s.status(today))}
      </li>`;
  };
  return `<section class="att-today card" aria-labelledby="att-today-title">
      <div class="tasks__head"><h2 class="home-sec" id="att-today-title">今日の出席</h2>
        <button type="button" class="btn btn--small btn--quiet" data-action="nav" data-route="/timetable">時間割</button></div>
      <ul class="att-today__list">${list.map(row).join('')}</ul>
    </section>`;
}

/**
 * 授業の画面の出席の欄：数・欠席の上限・付けていない回、これまでの授業日ごとのボタン。曜日がない授業は時間割へ案内する
 */
export function attendancePanel(data, course) {
  if (!course.weekday)
    return `<section class="att-panel card" aria-label="出席"><p class="muted">曜日と時限を決めると、出席を付けられます。<button type="button" class="link" data-action="nav" data-route="/timetable">時間割で決める</button></p></section>`;
  const s = summaryOf(data, course);
  if (!s) return '';
  const warn = limitText(s);
  const past = s.held.slice().reverse();
  const upcoming = s.dates.filter((d) => d > todayOf(data)).length;
  const row = (d) =>
    `<li class="att-row"><span class="att-row__date">${fmtDate(d)}</span>${statusButtons(course, d, s.status(d))}</li>`;
  return `<section class="att-panel card" aria-labelledby="att-title-${esc(course.id)}">
      <div class="tasks__head"><h2 class="home-sec" id="att-title-${esc(course.id)}">出席</h2>
        <span class="att-sum">出席 ${s.present}・遅刻 ${s.late}・欠席 <strong>${s.absent}</strong>／上限 ${s.limit}${s.cancelled ? `・休講 ${s.cancelled}` : ''}</span></div>
      ${warn ? `<p class="att-warn att-warn--${s.level}" role="note">${esc(warn)}</p>` : ''}
      ${s.unmarked.length ? `<p class="muted">付けていない授業が ${s.unmarked.length} 回あります</p>` : ''}
      ${past.length ? `<details class="att-list"${s.unmarked.length ? ' open' : ''}><summary>これまでの授業 ${past.length} 回${upcoming ? `（このあと ${upcoming} 回）` : ''}</summary><ul>${past.map(row).join('')}</ul></details>` : `<p class="muted">まだ授業日がありません${upcoming ? `（このあと ${upcoming} 回）` : ''}</p>`}
    </section>`;
}

/** 時間割の設定の欄（教室・欠席できる回数）の部品 */
export function roomInput(course) {
  return `<input class="input att-room" data-course-field="room" data-course-id="${esc(course.id)}" value="${esc(course.room ?? '')}" maxlength="${ROOM_MAX}" placeholder="教室" aria-label="${esc(course.name)} の教室">`;
}
export function limitInput(course, term) {
  return `<input class="input att-limit" type="number" min="0" max="${LIMIT_MAX}" data-course-field="absence_limit" data-course-id="${esc(course.id)}" value="${Number.isInteger(course.absence_limit) ? course.absence_limit : ''}" placeholder="${defaultLimit(term?.rounds ?? 15)}" aria-label="${esc(course.name)} の欠席できる回数">`;
}

// ---- 操作 ----
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-att-status]');
  if (!b || !state.data) return;
  const {attCourse: courseId, attDate: date, attStatus} = b.dataset;
  const status = b.getAttribute('aria-pressed') === 'true' ? null : attStatus;
  b.disabled = true;
  const r = await api['attendance.set']({courseId, date, status});
  b.disabled = false;
  if (r?.error) return toast(r.error, {error: true});
  await reload();
  const course = state.data.courses.find((c) => c.id === courseId);
  const s = course && summaryOf(state.data, course);
  // 欠席を付けて上限に近づいたら知らせる
  if (status === 'absent' && s && s.level !== 'ok')
    toast(`${course.name}：${limitText(s)}`, {error: s.level !== 'warn'});
});

document.addEventListener('change', async (e) => {
  const el = e.target.closest?.('[data-course-field]');
  if (!el) return;
  const courseId = el.dataset.courseId;
  const field = el.dataset.courseField;
  let patch;
  if (field === 'room') patch = {room: el.value};
  else if (field === 'absence_limit') patch = {absence_limit: el.value === '' ? null : Number(el.value)};
  else if (field === 'slot') {
    const [weekday, period] = el.value.split(':');
    patch = {weekday: weekday || '', period: period ? Number(period) : null};
  } else if (field === 'period') {
    const course = state.data?.courses.find((c) => c.id === courseId);
    patch = {weekday: course?.weekday ?? '', period: el.value ? Number(el.value) : null};
  } else return;
  const r = await api['course.update']({courseId, patch});
  if (r?.error) return toast(r.error, {error: true});
  await reload();
});
