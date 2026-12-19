// 試験日のカウントダウン（v0.44.1。shared/exam.js）：ホームの「試験まで」の付箋、フォルダの画面の札、試験日を決める窓
import {esc, toast} from '../ui-kit.js';
import {reload} from '../store.js';
import {todayJst} from '../../shared/schedule.js';
import {countdownText, daysUntil, examDateText, upcomingExams, validExamDate} from '../../shared/exam.js';

const api = window.daigaku;
const HOME_MAX = 4;

/** ホームの「試験まで」の付箋（これからの試験がなければ何も出さない） */
export function examCard(data, today = todayJst()) {
  const list = upcomingExams(data.courses, today).slice(0, HOME_MAX);
  if (!list.length) return '';
  const row = ({course, date, days}) => `<li class="exam__item${days <= 7 ? ' exam__item--soon' : ''}">
      <button type="button" class="link exam__name" data-action="open-course" data-id="${esc(course.id)}">${esc(course.name)}</button>
      <span class="exam__count"><b>${days > 1 ? days : ''}</b>${esc(days > 1 ? '日' : countdownText(days))}</span>
      <span class="exam__date muted">${esc(examDateText(date))}</span>
    </li>`;
  return `<section class="exam card" aria-labelledby="exam-title">
      <div class="tasks__head"><h2 class="home-sec" id="exam-title">試験まで</h2></div>
      <ul class="exam__list">${list.map(row).join('')}</ul>
    </section>`;
}

/**
 * フォルダの画面の見出しの下の札：試験日と、あと何日か（押すと直す）。決めていなければ何も出さない。
 * offer：決めていないときに「＋ 試験日を決める」を出す（資格の勉強をする社会人。ほかの人は「⋯」のメニューから）
 */
export function examChip(course, today = todayJst(), {offer = false} = {}) {
  if (!validExamDate(course.exam_date ?? ''))
    return offer
      ? `<button type="button" class="exam-chip exam-chip--add" data-action="exam-edit" data-id="${esc(course.id)}"><span class="ico ico--plus" aria-hidden="true"></span>試験日を決める</button>`
      : '';
  const days = daysUntil(course.exam_date, today);
  return `<button type="button" class="exam-chip${days < 0 ? ' exam-chip--past' : days <= 7 ? ' exam-chip--soon' : ''}" data-action="exam-edit" data-id="${esc(course.id)}" title="試験日を直す">
      <span class="ico ico--calendar" aria-hidden="true"></span>試験日 ${esc(examDateText(course.exam_date))}・<b>${esc(countdownText(days))}</b>
    </button>`;
}

/** 試験日を決める・直す・消す窓 */
export function openExamDialog(course) {
  const d = document.createElement('dialog');
  d.className = 'confirm-dialog exam-dialog';
  d.innerHTML = `<form method="dialog">
      <h3>試験日</h3>
      <p class="muted">${esc(course.name)} の試験の日を入れると、ホームとこの画面に、あと何日かを出します。</p>
      <label>試験日<input class="input" type="date" name="date" required></label>
      <p class="task-dialog__error" role="alert" hidden></p>
      <div class="confirm-dialog__foot">${course.exam_date ? '<button type="button" class="btn btn--quiet" data-clear>試験日を消す</button>' : ''}<button type="button" class="btn" data-cancel>キャンセル</button><button type="submit" class="btn btn--primary" value="ok">決める</button></div>
    </form>`;
  const f = d.querySelector('form');
  f.date.value = course.exam_date ?? '';
  const err = d.querySelector('.task-dialog__error');
  const save = async (date) => {
    const r = await api['course.update']({courseId: course.id, patch: {exam_date: date}});
    if (r?.error) {
      err.textContent = r.error;
      err.hidden = false;
      return false;
    }
    d.close('ok');
    toast(date ? `試験日を ${examDateText(date)} にしました` : '試験日を消しました');
    await reload();
    return true;
  };
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!validExamDate(f.date.value)) {
      err.textContent = '日付を入れてください';
      err.hidden = false;
      return;
    }
    void save(f.date.value);
  });
  d.querySelector('[data-cancel]').addEventListener('click', () => d.close('cancel'));
  d.querySelector('[data-clear]')?.addEventListener('click', () => void save(''));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}
