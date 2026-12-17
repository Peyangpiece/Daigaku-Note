// 時間割（SPEC §8.8。#/timetable）：今学期の授業と自分のフォルダを曜日・時限の表に。マスに教室と欠席の数。
// 授業のマス（曜日・時限が未定の授業は表の下の札）を押すと、その授業の曜日・時限・教室・欠席できる回数を入れる窓が開く。
// 授業の長さ（出席を聞く時刻）は 設定 → 学期 で選ぶ（views/term.js）
import {esc, jaWrap, toast} from '../ui-kit.js';
import {attachCourseSuggest} from '../course-suggest.js';
import {NAME_MAX, TEACHER_MAX} from '../../shared/course-catalog.js';
import {navigate, reload, state} from '../store.js';
import {folderShown} from './folder.js';
import {limitInput, minutesOf, roomInput, summaryOf, todayOf} from './attendance.js';
import {classTime, termFor, termLayout} from '../../shared/attendance.js';
import {layoutFields, readLayout} from './term-layout.js';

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
  // 時間割の型（月〜金・月〜土、何限まで）。型より外に置いた授業があれば、その曜日・時限も出す
  const layout = termLayout(term);
  const days = DAYS.filter((d) => d !== '土' || layout.days === 6 || courses.some((c) => c.weekday === '土'));
  const maxPeriod = Math.max(layout.count, ...courses.map((c) => c.period ?? 0));
  const todayWd = '日月火水木金土'[new Date(`${today}T00:00:00Z`).getUTCDay()];
  // 今日の授業のうち、いまの時限（始まり〜終わり）と次の時限に印（日本時間。学期の時限の時刻があるときだけ）
  const jst = new Date(Date.now() + 9 * 3_600_000);
  const nowMin = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  const toMin = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  const todayPeriods = [...new Set(courses.filter((c) => c.weekday === todayWd && c.period).map((c) => c.period))]
    .map((p) => ({p, t: classTime(term, {period: p}, minutes)}))
    .filter((x) => x.t)
    .sort((a, b) => toMin(a.t.start) - toMin(b.t.start));
  const nowP = todayPeriods.find((x) => toMin(x.t.start) <= nowMin && nowMin < toMin(x.t.end))?.p ?? null;
  const nextP = todayPeriods.find((x) => toMin(x.t.start) > nowMin)?.p ?? null;
  const mark = (day, p) => (day !== todayWd ? '' : p === nowP ? 'now' : p === nextP ? 'next' : '');
  const cell = (day, p) => {
    const here = courses.filter((c) => c.weekday === day && c.period === p);
    const m = mark(day, p);
    if (!here.length)
      return `<td class="tt-cell tt-cell--empty"><button type="button" class="tt-empty" data-tt-place="${day}:${p}" aria-haspopup="dialog" aria-label="${day}曜 ${p}限に授業を置く"><span aria-hidden="true">＋</span></button></td>`;
    return `<td class="tt-cell">${here
      .map((c) => {
        const s = summaryOf(data, c);
        const warn = s && s.level !== 'ok' ? ` tt-class--${s.level}` : '';
        return `<button type="button" class="tt-class${warn}${m ? ` tt-class--${m}` : ''}" data-tt-edit="${esc(c.id)}" aria-haspopup="dialog" title="${esc(c.name)} の情報を入れる" style="--tt-color: var(--c${c.color ?? 1})">
            ${m ? `<span class="tt-class__mark">${m === 'now' ? 'いま' : '次'}</span>` : ''}<span class="tt-class__name">${jaWrap(c.name)}</span>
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
  // 時間割の設定（すごい時間割にならう）：はじめて開いたときは表の上に開いて出し、決めたあとは表の下に畳んで置く
  const setup = term
    ? `<details class="card tt-setup"${layout.set ? '' : ' open'}>
      <summary>${layout.set ? '時間割の設定（曜日・何限まで・時刻）' : 'はじめに：時間割の形を決めましょう'}</summary>
      ${layout.set ? '' : '<p class="muted">授業のある曜日と、何限まであるか、各時限の時刻を決めます。時刻を入れると、表に出て、授業のあとに出席を聞けます。あとからここで変えられます。</p>'}
      ${layoutFields(layout)}
      <div class="actions"><button type="button" class="btn btn--primary" data-tt-layout-save="${esc(term.id)}">保存</button></div>
    </details>`
    : '';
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
    ${term && !layout.set ? setup : ''}
    ${courses.length || term ? grid : '<div class="card"><p>今学期の授業・フォルダがありません。ホームでフォルダを作るか、LMS とつなぐと時間割に置けます。</p><p><button type="button" class="btn btn--primary" data-action="nav" data-route="/">ホームでフォルダを作る</button></p></div>'}
    ${!term ? '<p class="muted">学期がないので、授業日と出席を数えられません。 <button type="button" class="link" data-action="nav" data-route="/settings/term">学期を設定する</button></p>' : ''}
    ${courses.length || term ? `<p class="muted tt-hint">${courses.length ? '授業を押すと、曜日・時限・教室・欠席できる回数を入れられます。' : ''}空いているマスを押すと、そこに授業を置けます（新しく作ることもできます）。</p>` : ''}
    ${term && layout.set ? setup : ''}
    ${unplaced}`;
}

const teacherInput = (value = '') =>
  `<input class="input tt-teacher" name="teacher" maxlength="${TEACHER_MAX}" placeholder="担当教員" value="${esc(value ?? '')}">`;

/**
 * 新しい授業を作って、そのマスに置く窓。授業名を入れると、自分の授業と同じ大学の候補を出し、選ぶと担当教員・教室も入れる。
 * 作るのは今学期の自分のフォルダ（folder.create）。曜日・時限・教室・担当教員は course.update で
 */
export function openNewCourse(day, period) {
  const d = document.createElement('dialog');
  d.className = 'confirm-dialog tt-edit tt-new';
  d.setAttribute('aria-labelledby', 'tt-new-title');
  d.innerHTML = `<form method="dialog">
      <h3 id="tt-new-title" class="tt-place__title">${day}曜 ${period}限に新しい授業</h3>
      <label>授業名<input class="input tt-new__name" name="name" maxlength="${NAME_MAX}" required placeholder="例：管理会計"></label>
      <label>担当教員${teacherInput()}</label>
      <label>教室<input class="input att-room" name="room" maxlength="40" placeholder="教室"></label>
      <p class="muted tt-edit__note">今学期の自分のフォルダを作ります。授業名を入れると、自分の授業と同じ大学の人が入れた授業を候補に出します。</p>
      <div class="confirm-dialog__foot">
        <button type="submit" class="btn" value="cancel" formnovalidate>キャンセル</button>
        <button type="submit" class="btn btn--primary" value="ok">作って置く</button>
      </div>
    </form>`;
  const f = d.querySelector('form');
  const field = (name) => f.elements.namedItem(name);
  const detach = attachCourseSuggest(field('name'), {
    onPick: (e) => {
      if (e.teacher) field('teacher').value = e.teacher;
      if (e.room) field('room').value = e.room;
    }
  });
  const leave = new AbortController();
  window.addEventListener('hashchange', () => d.close('cancel'), {signal: leave.signal});
  d.addEventListener('close', async () => {
    leave.abort();
    detach();
    d.remove();
    if (d.returnValue !== 'ok') return;
    const name = field('name').value.trim();
    if (!name) return;
    const r = await window.daigaku['folder.create']({name, scope: 'term', mode: 'new'});
    if (r?.error || !r?.courseId) return toast(r?.error ?? 'フォルダを作れませんでした', {error: true});
    const u = await window.daigaku['course.update']({
      courseId: r.courseId,
      patch: {weekday: day, period, teacher: field('teacher').value, room: field('room').value}
    });
    if (u?.error) toast(u.error, {error: true});
    await reload();
  });
  document.body.append(d);
  d.showModal();
  field('name').focus();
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
      <label>担当教員${teacherInput(c.teacher)}</label>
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
      teacher: field('teacher').value,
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

/** 空いているマスに授業を置く窓。今学期の授業（未定のものが先）から選ぶか、新しいフォルダを作って置く */
export function openPlacePicker(day, period) {
  const data = state.data;
  if (!data) return;
  const courses = timetableCourses(data)
    .slice()
    .sort((a, b) => Number(!!(a.weekday && a.period)) - Number(!!(b.weekday && b.period)));
  const where = (c) =>
    c.weekday && c.period ? `${c.weekday}曜 ${c.period}限から移す` : c.weekday ? `${c.weekday}曜（時限なし）` : '未定';
  const d = document.createElement('dialog');
  d.className = 'confirm-dialog tt-edit tt-place';
  d.setAttribute('aria-labelledby', 'tt-place-title');
  d.innerHTML = `<form method="dialog">
      <h3 id="tt-place-title" class="tt-place__title">${day}曜 ${period}限に置く授業</h3>
      ${
        courses.length
          ? `<ul class="tt-place__list">${courses
              .map(
                (c) =>
                  `<li><button type="submit" class="tt-chip tt-place__item" value="${esc(c.id)}" style="--tt-color: var(--c${c.color ?? 1})"><span>${esc(c.name)}</span><span class="muted">${where(c)}</span></button></li>`
              )
              .join('')}</ul>`
          : '<p class="muted">今学期の授業・フォルダがまだありません。</p>'
      }
      <div class="confirm-dialog__foot tt-edit__foot">
        <button type="submit" class="btn btn--quiet tt-edit__open" value="new">＋ 新しい授業を作って置く</button>
        <button type="submit" class="btn" value="cancel">キャンセル</button>
      </div>
    </form>`;
  const leave = new AbortController();
  window.addEventListener('hashchange', () => d.close('cancel'), {signal: leave.signal});
  d.addEventListener('close', async () => {
    leave.abort();
    d.remove();
    const v = d.returnValue;
    if (!v || v === 'cancel') return;
    if (v === 'new') return openNewCourse(day, period);
    const courseId = v;
    const r = await window.daigaku['course.update']({courseId, patch: {weekday: day, period}});
    if (r?.error) return toast(r.error, {error: true});
    await reload();
  });
  document.body.append(d);
  d.showModal();
}

document.addEventListener('click', async (e) => {
  const save = e.target.closest?.('[data-tt-layout-save]');
  if (save) {
    save.disabled = true;
    const r = await window.daigaku['term.layout']({
      termId: save.dataset.ttLayoutSave,
      ...readLayout(save.closest('.tt-setup'))
    }).finally(() => (save.disabled = false));
    if (r?.error) return toast(r.error, {error: true});
    toast('時間割の設定を保存しました');
    return reload();
  }
  const b = e.target.closest?.('[data-tt-edit]');
  if (b) return openCourseEditor(b.dataset.ttEdit);
  const empty = e.target.closest?.('[data-tt-place]');
  if (empty) {
    const [day, p] = empty.dataset.ttPlace.split(':');
    openPlacePicker(day, Number(p));
  }
});
