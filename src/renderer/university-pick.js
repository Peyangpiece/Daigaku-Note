// 大学を名前で探して選ぶ欄（v0.43.0。SPEC §6.14）：初回のセットアップと 設定 → 基本。
// 名前を入れると、文部科学省の学校コードの一覧（shared/universities.js）から当てはまる大学・短大・高専を出し、選ぶと学校コードを覚える。
// 同じ大学の授業の候補・時間割の型は、この学校コードで分ける。一覧にない学校は名前だけ（学校コードなし）。
// 選んだとき・名前だけで離れたときは、欄から 'univ-change' {code, name} を出す（設定はそこで保存する）
import {esc} from './ui-kit.js';
import {KIND_LABEL, searchUniversities, universityByCode} from '../shared/university-search.js';

let seq = 0;

const stateText = (code, name) => {
  const u = code ? universityByCode(code) : null;
  if (u)
    return `<span class="univ-pick__ok"><span class="ico ico--check" aria-hidden="true"></span>${esc(u.name)}（${esc(u.pref)}・${KIND_LABEL[u.kind]}）</span>`;
  return name ? '一覧から選んでください。一覧にない学校は、名前だけ記録します（同じ大学の候補は使えません）' : '';
};

/** 欄の HTML。code・name はいま覚えている大学 */
export function universityField({code = '', name = '', id = 'univ-q', label = '大学名'} = {}) {
  const list = `univ-list-${++seq}`;
  return `<div class="univ-pick" data-univ-pick data-sent="${esc(name)}"${code ? ` data-picked="${esc(name)}"` : ''}>
      <label for="${id}">${esc(label)}</label>
      <input class="input" id="${id}" data-univ-q value="${esc(name)}" maxlength="60" placeholder="名前の一部で探す（例：早稲田・東北）" autocomplete="off"
        role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${list}">
      <input type="hidden" data-univ-code value="${esc(code)}">
      <ul class="cs-list univ-pick__list" id="${list}" role="listbox" aria-label="大学の候補" hidden></ul>
      <p class="muted univ-pick__state" aria-live="polite">${stateText(code, name)}</p>
    </div>`;
}

/** 欄から読む：{code, name}（code は一覧から選んだときだけ） */
export function readUniversity(root = document) {
  const box = root.querySelector('[data-univ-pick]');
  if (!box) return {code: '', name: ''};
  return {code: box.querySelector('[data-univ-code]').value, name: box.querySelector('[data-univ-q]').value.trim()};
}

const boxOf = (el) => el?.closest?.('[data-univ-pick]');
const listOf = (box) => box.querySelector('.univ-pick__list');

function close(box) {
  const list = listOf(box);
  list.hidden = true;
  box.querySelector('[data-univ-q]').setAttribute('aria-expanded', 'false');
  box.dataset.active = '-1';
}

function show(box) {
  const q = box.querySelector('[data-univ-q]');
  const hits = searchUniversities(q.value, 10);
  const list = listOf(box);
  list.innerHTML = hits.length
    ? hits
        .map(
          (u, i) =>
            `<li role="option" id="${list.id}-${i}" class="cs-item" data-univ-code-pick="${u.code}" aria-selected="false"><span class="cs-item__name">${esc(u.name)}</span><span class="cs-item__sub">${esc(u.pref)}・${KIND_LABEL[u.kind]}</span></li>`
        )
        .join('')
    : q.value.trim()
      ? '<li class="cs-item univ-pick__none" aria-disabled="true">見つかりません（一覧にない学校は、そのまま名前を入れてください）</li>'
      : '';
  list.hidden = !list.innerHTML;
  q.setAttribute('aria-expanded', String(!list.hidden));
  box.dataset.active = '-1';
}

function pick(box, code) {
  const u = universityByCode(code);
  if (!u) return;
  box.querySelector('[data-univ-q]').value = u.name;
  box.querySelector('[data-univ-code]').value = u.code;
  box.querySelector('.univ-pick__state').innerHTML = stateText(u.code, u.name);
  box.dataset.picked = u.name;
  close(box);
  box.dispatchEvent(new CustomEvent('univ-change', {bubbles: true, detail: {code: u.code, name: u.name}}));
}

document.addEventListener('input', (e) => {
  if (!e.target.matches?.('[data-univ-q]')) return;
  const box = boxOf(e.target);
  // 名前を変えたら、選んでいた大学は外す（選び直すまで学校コードなし）
  if (box.dataset.picked !== e.target.value) {
    box.querySelector('[data-univ-code]').value = '';
    box.querySelector('.univ-pick__state').innerHTML = stateText('', e.target.value.trim());
  }
  show(box);
});

document.addEventListener('keydown', (e) => {
  if (!e.target.matches?.('[data-univ-q]') || e.isComposing) return;
  const box = boxOf(e.target);
  const list = listOf(box);
  const items = [...list.querySelectorAll('[data-univ-code-pick]')];
  if (list.hidden || !items.length) return;
  let i = Number(box.dataset.active ?? -1);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    i = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    box.dataset.active = String(i);
    items.forEach((li, j) => li.setAttribute('aria-selected', String(j === i)));
    e.target.setAttribute('aria-activedescendant', items[i].id);
  } else if (e.key === 'Enter' && i >= 0) {
    e.preventDefault();
    e.stopPropagation();
    pick(box, items[i].dataset.univCodePick);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    close(box);
  }
});

// 押した候補を、入力欄の blur より先に受ける
document.addEventListener('pointerdown', (e) => {
  const li = e.target.closest?.('[data-univ-code-pick]');
  if (!li) return;
  e.preventDefault();
  pick(boxOf(li), li.dataset.univCodePick);
});

// 離れたとき：一覧を閉じる。選ばずに名前を変えたなら、名前だけで知らせる
document.addEventListener('focusout', (e) => {
  if (!e.target.matches?.('[data-univ-q]')) return;
  const box = boxOf(e.target);
  setTimeout(() => {
    if (!box.isConnected) return;
    close(box);
    const code = box.querySelector('[data-univ-code]').value;
    const name = e.target.value.trim();
    if (!code && box.dataset.sent !== name) {
      box.dataset.sent = name;
      box.dispatchEvent(new CustomEvent('univ-change', {bubbles: true, detail: {code: '', name}}));
    }
  }, 120);
});
