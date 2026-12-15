// 出席（SPEC §8.8）：ホームの「今日の出席」、授業の画面の出席の欄、出席を付けるボタン。時間割の表は views/timetable.js。
// 出席は自分で付ける記録（data.attendance）。授業日・欠席の上限は shared/attendance.js で数える
import {confirmDialog, esc, toast} from '../ui-kit.js';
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
    return `<section class="att-panel card" aria-label="出席"><p class="muted">曜日と時限を決めると、出席を付けられます。<button type="button" class="link" data-tt-edit="${esc(course.id)}" aria-haspopup="dialog">曜日・時限・教室を決める</button></p></section>`;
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
      <p class="muted att-where">${[`${esc(course.weekday)}曜${course.period ? ` ${course.period}限` : ''}`, course.room && esc(course.room), course.teacher && esc(course.teacher)].filter(Boolean).join('・')}
        <button type="button" class="link att-edit" data-tt-edit="${esc(course.id)}" aria-haspopup="dialog">直す</button></p>
      ${warn ? `<p class="att-warn att-warn--${s.level}" role="note">${esc(warn)}</p>` : ''}
      ${s.unmarked.length ? `<p class="muted att-unmarked">付けていない授業が ${s.unmarked.length} 回あります <button type="button" class="btn btn--quiet btn--small" data-att-bulk="${esc(course.id)}">まとめて出席にする</button></p>` : ''}
      ${past.length ? `<details class="att-list" id="att-list-${esc(course.id)}"><summary>これまでの授業 ${past.length} 回${upcoming ? `（このあと ${upcoming} 回）` : ''}</summary><ul>${past.map(row).join('')}</ul></details>` : `<p class="muted">まだ授業日がありません${upcoming ? `（このあと ${upcoming} 回）` : ''}</p>`}
    </section>`;
}

/** 時間割の入力の窓（views/timetable.js）の欄：教室・欠席できる回数 */
export function roomInput(course) {
  return `<input class="input att-room" name="room" value="${esc(course.room ?? '')}" maxlength="${ROOM_MAX}" placeholder="教室" aria-label="${esc(course.name)} の教室">`;
}
export function limitInput(course, term) {
  return `<input class="input att-limit" name="limit" type="number" min="0" max="${LIMIT_MAX}" value="${Number.isInteger(course.absence_limit) ? course.absence_limit : ''}" placeholder="${defaultLimit(term?.rounds ?? 15)}" aria-label="${esc(course.name)} の欠席できる回数">`;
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

// 付けていない過ぎた授業を、まとめて出席にする（確かめてから。あとで「元に戻す」で付けていない状態に戻せる）
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-att-bulk]');
  if (!b || !state.data) return;
  const course = state.data.courses.find((c) => c.id === b.dataset.attBulk);
  const s = course && summaryOf(state.data, course);
  if (!s?.unmarked.length) return;
  const dates = s.unmarked.slice();
  const ok = await confirmDialog(
    `${course.name} の付けていない ${dates.length} 回を、すべて「出席」にしますか？\n欠席・遅刻だった回は、このあと「これまでの授業」で直せます。`,
    {ok: '出席にする'}
  );
  if (!ok) return;
  const r = await api['attendance.setMany']({courseId: course.id, dates, status: 'present'});
  if (r?.error) return toast(r.error, {error: true});
  await reload();
  toast(`${dates.length} 回を出席にしました`, {
    action: {
      label: '元に戻す',
      run: async () => {
        const u = await api['attendance.setMany']({courseId: course.id, dates, status: null});
        if (u?.error) return toast(u.error, {error: true});
        await reload();
      }
    }
  });
});
