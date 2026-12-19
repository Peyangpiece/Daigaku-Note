// 課題と締め切り（SPEC §8.7）：ホームと授業の画面の「締め切り」のカード、足す・直す窓、資料から見つけた候補。
// 課題は state.get の data.tasks。候補（task.suggest）は描いたあとに聞いて、カードの中に差し込む（本文を読むのに時間がかかるため）
import {esc, confirmDialog, toast} from '../ui-kit.js';
import {reload, state} from '../store.js';
import {
  KIND_LABEL,
  NOTE_MAX,
  TASK_KINDS,
  TITLE_MAX,
  addDays,
  arrangeTasks,
  decodeEntities,
  dueLabel
} from '../../shared/tasks.js';
import {todayJst} from '../../shared/schedule.js';
import {classDates, termFor} from '../../shared/attendance.js';
import {features} from '../../shared/profile.js';

const api = window.daigaku;
const OPEN_MAX = 8; // ホームに並べる数（ほかは「ほか N 件」で開く）
const DONE_MAX = 10;

/** 言い方：大学生は「課題・授業」、社会人は「やること・フォルダ」（v0.44.0） */
const words = (data) =>
  features(data?.settings ?? {}).school
    ? {task: '課題', course: '授業', kinds: KIND_LABEL, example: '例：期末レポート（2000 字）'}
    : {
        task: 'やること',
        course: 'フォルダ',
        kinds: {...KIND_LABEL, report: '提出物', quiz: '確認テスト'},
        example: '例：報告書の提出・資格試験の申し込み'
      };

const courseName = (data, id) => data.courses.find((c) => c.id === id)?.name ?? '';
const BUCKET_CLASS = {over: 'task--over', today: 'task--today', tomorrow: 'task--soon'};

function taskRow(data, t, {showCourse}) {
  const done = !!t.done_at;
  // 名前が授業名で始まる（資料から足した「授業名 第N回 レポート」）なら、授業名を 2 度出さない
  const name = showCourse ? courseName(data, t.course_id) : '';
  const course = name && !t.title.startsWith(decodeEntities(name)) ? name : '';
  const from =
    t.material_id && t.page
      ? ` <button type="button" class="link task__from" data-action="nav" data-route="/viewer/${esc(t.material_id)}?page=${t.page}" title="見つけた資料のページを開く">資料 p.${t.page}</button>`
      : '';
  return `<li class="task ${done ? 'task--done' : (BUCKET_CLASS[t.bucket] ?? '')}" data-task-id="${esc(t.id)}">
      <input type="checkbox" class="task__check" data-task-act="done" ${done ? 'checked' : ''} aria-label="${esc(t.title)} を${done ? '済みから戻す' : '済みにする'}">
      <button type="button" class="task__title" data-task-act="edit">${esc(t.title)}</button>
      <span class="task__meta"><span class="task__due">${esc(dueLabel(t))}</span>${course ? ` <span class="muted">${esc(course)}</span>` : ''} <span class="task__kind">${esc(words(data).kinds[t.kind] ?? '')}</span>${from}</span>
    </li>`;
}

/**
 * 締め切りのカード。courseId があればその授業の課題だけ（授業の画面）。
 * 課題も、資料の候補を探す授業もなければ何も出さない（ホーム。授業の画面では足すボタンだけの小さなカードを出す）
 */
export function tasksCard(data, {courseId = null} = {}) {
  const all = (data.tasks ?? []).filter((t) => !courseId || t.course_id === courseId);
  const {open, done} = arrangeTasks(all);
  const showCourse = !courseId;
  const shown = courseId ? open : open.slice(0, OPEN_MAX);
  const rest = open.slice(shown.length);
  const recent = done.slice(0, DONE_MAX);
  const over = open.filter((t) => t.bucket === 'over').length;
  const soon = open.filter((t) => t.bucket === 'today' || t.bucket === 'tomorrow').length;
  const sum = [over ? `過ぎた ${over}` : '', soon ? `今日・明日 ${soon}` : ''].filter(Boolean).join('・');
  const w = words(data);
  const list = shown.length
    ? `<ul class="tasks__list">${shown.map((t) => taskRow(data, t, {showCourse})).join('')}</ul>`
    : `<p class="muted tasks__empty">${all.length ? `いまの${w.task}はぜんぶ済みです` : courseId ? `まだ${w.task}はありません（前の日の夜と当日の朝に知らせます）` : `まだ${w.task}はありません。「＋ ${w.task}」で締め切りを入れると、前の日の夜と当日の朝に知らせます`}</p>`;
  return `<section class="tasks card" aria-labelledby="tasks-title-${esc(courseId ?? 'home')}" data-tasks="${esc(courseId ?? '')}">
      <div class="tasks__head"><h2 class="home-sec" id="tasks-title-${esc(courseId ?? 'home')}">締め切り${sum ? ` <span class="tasks__sum">${esc(sum)}</span>` : ''}</h2>
        <button type="button" class="btn btn--small" data-task-act="add"${courseId ? ` data-course-id="${esc(courseId)}"` : ''}>＋ ${w.task}</button></div>
      ${list}
      ${rest.length ? `<details class="tasks__more"><summary>ほか ${rest.length} 件</summary><ul class="tasks__list">${rest.map((t) => taskRow(data, t, {showCourse})).join('')}</ul></details>` : ''}
      <div class="tasks__suggest" data-task-suggest="${esc(courseId ?? '')}" aria-live="polite">${suggestHtml(courseId ?? '')}</div>
      ${recent.length ? `<details class="tasks__done"><summary>済み ${done.length}</summary><ul class="tasks__list">${recent.map((t) => taskRow(data, t, {showCourse})).join('')}</ul></details>` : ''}
    </section>`;
}

// ---- 資料から見つけた候補（描いたあとに聞く。60 秒は聞き直さない。本文を読んでいる間は 5 秒ごと） ----
const cache = new Map(); // courseId（'' はホーム）→ {at, list, pending}
let polling = null;

function suggestHtml(scope) {
  const c = cache.get(scope);
  if (!c?.list.length)
    return c?.pending ? '<p class="muted tasks__reading">資料を読んで締め切りを探しています…</p>' : '';
  const row = (s, i) => `<li class="task-suggest" data-suggest-index="${i}">
      <span class="task-suggest__body"><strong>${esc(s.title)}</strong> <span class="task__due">${esc(dueLabel(s))}</span>
        <span class="muted">${esc(s.material)} p.${s.page}</span>
        <span class="task-suggest__quote">${esc(s.quote)}</span></span>
      <span class="task-suggest__acts"><button type="button" class="btn btn--small btn--primary" data-task-act="adopt">足す</button><button type="button" class="btn btn--small btn--quiet" data-task-act="dismiss">無視</button></span>
    </li>`;
  return `<details class="tasks__found"${c.list.length <= 3 ? ' open' : ''}><summary>資料から見つけた締め切り ${c.list.length}</summary>
      <ul class="tasks__list">${c.list.map(row).join('')}</ul></details>`;
}

async function loadSuggest(scope, {force = false} = {}) {
  const c = cache.get(scope);
  if (!force && c && Date.now() - c.at < 60_000 && !c.pending) return;
  const r = await api['task.suggest']({courseId: scope || undefined});
  if (r?.error) return;
  cache.set(scope, {at: Date.now(), list: r.suggestions ?? [], pending: !!r.pending});
  for (const el of document.querySelectorAll(`[data-task-suggest="${CSS.escape(scope)}"]`))
    el.innerHTML = suggestHtml(scope);
  clearTimeout(polling);
  if (r.pending) polling = setTimeout(() => document.querySelector('[data-task-suggest]') && fill(true), 5000);
}

function fill(force = false) {
  for (const el of document.querySelectorAll('[data-task-suggest]'))
    loadSuggest(el.dataset.taskSuggest, {force}).catch(() => {});
}
document.addEventListener('rendered', () => fill());

/** 課題が変わったら、候補も聞き直す */
async function changed() {
  cache.clear();
  await reload();
}

// ---- 足す・直す窓 ----

/** 足す・直す窓。task（直すとき）か preset（候補・授業の画面から足すとき）を入れて開く */
export function openTaskDialog(data, {task = null, preset = {}} = {}) {
  const t = {kind: 'report', due: '', due_time: '', note: '', title: '', course_id: null, ...preset, ...(task ?? {})};
  // 選べる授業：今学期の授業と、自分のフォルダ（home.js の importTargets に近いもの。循環 import を避けて自分で持つ）
  const targets = data.courses.filter((c) => !c.hidden && (c.kind === 'folder' || c.term_id === data.currentTermId));
  if (t.course_id && !targets.some((c) => c.id === t.course_id)) {
    const c = data.courses.find((x) => x.id === t.course_id);
    if (c) targets.push(c);
  }
  const w = words(data);
  const school = features(data.settings ?? {}).school;
  const d = document.createElement('dialog');
  d.className = 'confirm-dialog task-dialog';
  d.innerHTML = `<form method="dialog">
      <h3>${task ? `${w.task}を直す` : `${w.task}を足す`}</h3>
      <label>名前<input class="input" name="title" maxlength="${TITLE_MAX}" required autofocus placeholder="${esc(w.example)}"></label>
      <label>${w.course}<select class="input" name="course_id"><option value="">${w.course}を選ばない</option>${targets
        .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)
        .join('')}</select></label>
      <div class="task-dialog__row">
        <label>締め切りの日<input class="input" type="date" name="due" required></label>
        <label>時刻（なくてもよい）<input class="input" type="time" name="due_time"></label>
      </div>
      <div class="task-dialog__quick" role="group" aria-label="締め切りの日をすぐ選ぶ">
        <button type="button" class="btn btn--small" data-due-quick="0">今日</button><button type="button" class="btn btn--small" data-due-quick="1">明日</button><button type="button" class="btn btn--small" data-due-quick="7">1 週間後</button><button type="button" class="btn btn--small" data-due-quick="class" hidden>次の授業の日</button>
      </div>
      <label>種類<select class="input" name="kind">${TASK_KINDS.map((k) => `<option value="${k}">${esc(w.kinds[k])}</option>`).join('')}</select></label>
      <label>メモ<textarea class="input" name="note" rows="3" maxlength="${NOTE_MAX}" placeholder="提出先・字数など"></textarea></label>
      <p class="task-dialog__error" role="alert" hidden></p>
      <div class="confirm-dialog__foot">${task ? '<button type="button" class="btn btn--quiet task-dialog__remove" data-remove>消す</button>' : ''}<button type="button" class="btn" data-cancel>キャンセル</button><button type="submit" class="btn btn--primary" value="ok">${task ? '直す' : '足す'}</button></div>
    </form>`;
  const f = d.querySelector('form');
  f.title.value = t.title ?? '';
  f.course_id.value = t.course_id ?? '';
  f.due.value = t.due || todayJst();
  f.due_time.value = t.due_time ?? '';
  f.kind.value = t.kind ?? 'report';
  f.note.value = t.note ?? '';
  // 締め切りの日をすぐ選ぶ：今日・明日・1 週間後と、授業を選んでいれば「次の授業の日」（授業で出た課題は次の授業までが多い）
  const nextClass = () => {
    if (!school) return null; // 社会人は時間割を使わない
    const c = data.courses.find((x) => x.id === f.course_id.value);
    const today = todayJst();
    return classDates(c, termFor(c, data.terms ?? [], today)).find((x) => x > today) ?? null;
  };
  const classBtn = d.querySelector('[data-due-quick="class"]');
  const showClass = () => {
    const n = nextClass();
    classBtn.hidden = !n;
    if (n) classBtn.textContent = `次の授業の日（${Number(n.slice(5, 7))}月${Number(n.slice(8))}日）`;
  };
  showClass();
  f.course_id.addEventListener('change', showClass);
  d.querySelector('.task-dialog__quick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-due-quick]');
    if (!b) return;
    const v = b.dataset.dueQuick;
    const due = v === 'class' ? nextClass() : addDays(todayJst(), Number(v));
    if (due) f.due.value = due;
  });
  const err = d.querySelector('.task-dialog__error');
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); // Enter でも「足す」（キャンセルは type=button）
    const body = {
      title: f.title.value,
      course_id: f.course_id.value || null,
      due: f.due.value,
      due_time: f.due_time.value || null,
      kind: f.kind.value,
      note: f.note.value,
      round_id: t.round_id ?? null
    };
    const r = task ? await api['task.save']({id: task.id, task: body}) : await api['task.save']({task: body});
    if (r?.error) {
      err.textContent = r.error;
      err.hidden = false;
      return;
    }
    d.close('ok');
    toast(task ? `${w.task}を直しました` : `${w.task}を足しました`);
    await changed();
  });
  d.querySelector('[data-cancel]').addEventListener('click', () => d.close('cancel'));
  d.querySelector('[data-remove]')?.addEventListener('click', async () => {
    if (!(await confirmDialog(`「${task.title}」を消しますか？`, {ok: '消す', danger: true}))) return;
    const r = await api['task.remove']({id: task.id});
    if (r?.error) return toast(r.error, {error: true});
    d.close('removed');
    // 消したあとの知らせから戻せる（v0.42.4）。中身・済ませた日を引き継いで足し直す
    toast(`${w.task}を消しました`, {
      action: {
        label: '元に戻す',
        run: async () => {
          const b = await api['task.restore']({task});
          if (b?.error) return toast(b.error, {error: true});
          toast('戻しました');
          await changed();
        }
      }
    });
    await changed();
  });
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}

// ---- カードの中の操作 ----
document.addEventListener('click', async (e) => {
  const el = e.target.closest?.('[data-task-act]');
  if (!el || !state.data) return;
  const act = el.dataset.taskAct;
  const data = state.data;
  if (act === 'add') return openTaskDialog(data, {preset: {course_id: el.dataset.courseId ?? null}});
  const row = el.closest('[data-task-id]');
  const task = row && (data.tasks ?? []).find((t) => t.id === row.dataset.taskId);
  if (act === 'edit' && task) return openTaskDialog(data, {task});
  if (act === 'done' && task) {
    const r = await api['task.done']({id: task.id, done: el.checked});
    if (r?.error) return toast(r.error, {error: true});
    // 済みにしたら、すぐあとなら「元に戻す」で戻せる（押しまちがい）
    if (el.checked)
      toast(`「${task.title}」を済みにしました`, {
        action: {
          label: '元に戻す',
          run: async () => {
            const u = await api['task.done']({id: task.id, done: false});
            if (u?.error) return toast(u.error, {error: true});
            await changed();
          }
        }
      });
    return changed();
  }
  const li = el.closest('[data-suggest-index]');
  const scope = el.closest('[data-task-suggest]')?.dataset.taskSuggest ?? '';
  const s = li && cache.get(scope)?.list[Number(li.dataset.suggestIndex)];
  if (!s) return;
  el.disabled = true;
  if (act === 'adopt') {
    const r = await api['task.adopt']({suggestion: s});
    if (r?.error) return ((el.disabled = false), toast(r.error, {error: true}));
    toast(`「${s.title}」を足しました（名前や時刻は押すと直せます）`);
    return changed();
  }
  if (act === 'dismiss') {
    const r = await api['task.dismiss']({key: s.key});
    if (r?.error) return ((el.disabled = false), toast(r.error, {error: true}));
    const c = cache.get(scope);
    c.list = c.list.filter((x) => x !== s);
    for (const box of document.querySelectorAll(`[data-task-suggest="${CSS.escape(scope)}"]`))
      box.innerHTML = suggestHtml(scope);
  }
});
