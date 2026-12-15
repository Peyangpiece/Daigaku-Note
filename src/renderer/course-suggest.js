// 授業名を入れているときの候補（docs/SPEC.md §8.9。v0.42.0）：自分の授業（ほかの学期も）と、同じ大学の人が入れた授業名・担当教員・教室。
// 入力欄の下に一覧を出す（↑↓で選び Enter、Esc で閉じる）。選ぶと授業名を入れ、onPick({name, teacher, room}) を呼ぶ
import {esc} from './ui-kit.js';

let seq = 0;

/** input に候補を付ける。戻りは外す関数 */
export function attachCourseSuggest(input, {onPick = () => {}} = {}) {
  const id = `cs-${++seq}`;
  const list = document.createElement('ul');
  list.className = 'cs-list';
  list.id = id;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '授業の候補');
  list.hidden = true;
  input.after(list);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', id);
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('autocomplete', 'off');
  let items = [];
  let active = -1;
  let timer = 0;
  let ask = 0;

  const close = () => {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  };
  const mark = () => {
    list.querySelectorAll('[role=option]').forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    if (active >= 0) input.setAttribute('aria-activedescendant', `${id}-${active}`);
    else input.removeAttribute('aria-activedescendant');
  };
  const show = () => {
    if (!items.length) return close();
    list.innerHTML = items
      .map((e, i) => {
        const sub = [e.teacher, e.room].filter(Boolean).map(esc).join('・');
        const from = e.mine ? '自分の授業' : e.n ? `同じ大学 ${e.n} 人` : '同じ大学';
        return `<li role="option" id="${id}-${i}" data-i="${i}" aria-selected="false" class="cs-item"><span class="cs-item__name">${esc(e.name)}</span>${sub ? `<span class="cs-item__sub">${sub}</span>` : ''}<span class="cs-item__from">${from}</span></li>`;
      })
      .join('');
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    active = -1;
  };
  const pick = (i) => {
    const e = items[i];
    if (!e) return;
    input.value = e.name;
    close();
    onPick({name: e.name, teacher: e.teacher ?? '', room: e.room ?? ''});
    input.dispatchEvent(new Event('change', {bubbles: true}));
  };
  const lookup = async () => {
    const q = input.value.trim();
    const mine = ++ask;
    if (!q) {
      items = [];
      return close();
    }
    const r = await window.daigaku['catalog.suggest']({q}).catch(() => null);
    if (mine !== ask || document.activeElement !== input) return; // 古い答え・離れたあとは出さない
    items = Array.isArray(r?.items) ? r.items : [];
    show();
  };

  const onInput = () => {
    clearTimeout(timer);
    timer = setTimeout(lookup, 250);
  };
  const onKey = (e) => {
    if (list.hidden || e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = items.length;
      active = e.key === 'ArrowDown' ? (active + 1) % n : (active - 1 + n) % n;
      mark();
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      e.stopPropagation();
      pick(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // 窓（dialog）を閉じずに、候補だけ閉じる
      close();
    }
  };
  // 押した候補を、入力欄の blur より先に受ける
  const onDown = (e) => {
    const li = e.target.closest('[data-i]');
    if (!li) return;
    e.preventDefault();
    pick(Number(li.dataset.i));
  };
  const onBlur = () => setTimeout(close, 120);
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKey);
  input.addEventListener('blur', onBlur);
  list.addEventListener('pointerdown', onDown);
  return () => {
    clearTimeout(timer);
    input.removeEventListener('input', onInput);
    input.removeEventListener('keydown', onKey);
    input.removeEventListener('blur', onBlur);
    list.remove();
  };
}
