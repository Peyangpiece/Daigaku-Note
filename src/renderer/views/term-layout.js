// 時間割の型の入力欄（v0.43.0。SPEC §8.8）：授業の曜日（月〜金・月〜土）・何限まで・時間の型・各時限の始まりと終わり。
// 学期の設定（views/term.js・セットアップ）と、時間割の画面の「時間割の設定」（views/timetable.js）で同じ欄を使う。
// 欄は [data-layout] の中に置き、readLayout でその中から読む
import {esc} from '../ui-kit.js';
import {COUNT_CHOICES, PERIOD_COUNT} from '../../shared/attendance.js';
import {PERIOD_PRESETS, presetTimes} from '../../shared/schedule.js';

/** 入力欄。layout は shared/attendance.js の termLayout の形 */
export function layoutFields(layout) {
  const {days, count, starts, ends} = layout;
  // 型を決めていない学期：同じ大学の人が使っている型があれば入れる（描いたあとで聞く）
  if (!layout.set) queueMicrotask(fillShared);
  const radio = (n, label) =>
    `<label class="tl-seg__opt"><input type="radio" name="tl-days" value="${n}" data-tl-days ${days === n ? 'checked' : ''}><span>${label}</span></label>`;
  const row = (i) =>
    `<div class="tl-row" data-tl-row="${i}"${i > count ? ' hidden' : ''}>
      <span class="tl-row__n">${i}限</span>
      <input class="input" type="time" data-tl-start="${i}" value="${esc(starts?.[i] ?? '')}" aria-label="${i}限の始まり">
      <span class="tl-row__to" aria-hidden="true">〜</span>
      <input class="input" type="time" data-tl-end="${i}" value="${esc(ends?.[i] ?? '')}" aria-label="${i}限の終わり">
    </div>`;
  return `<div class="tl" data-layout${layout.set ? '' : ' data-tl-unset'}>
      <p class="tl-share" role="status" hidden></p>
      <div class="tl-line">
        <span class="tl-label" id="tl-days-label">授業の曜日</span>
        <div class="tl-seg" role="radiogroup" aria-labelledby="tl-days-label">${radio(5, '月〜金')}${radio(6, '月〜土')}</div>
      </div>
      <label class="tl-line"><span class="tl-label">何限まで</span>
        <select class="input tl-count" data-tl-count>${COUNT_CHOICES.map((n) => `<option value="${n}" ${n === count ? 'selected' : ''}>${n} 限</option>`).join('')}</select></label>
      <label class="tl-line"><span class="tl-label">時間の型</span>
        <select class="input" data-tl-preset><option value="">${starts ? '（下の時刻のまま）' : '（選ぶと下に入ります）'}</option>${Object.keys(
          PERIOD_PRESETS
        )
          .map((p) => `<option>${esc(p)}</option>`)
          .join('')}</select></label>
      <div class="tl-rows" role="group" aria-label="各時限の時刻">
        <p class="muted tl-hint">大学の時刻に合わせて 1 つずつ直せます。始まりを入れると、終わりは前の時限と同じ長さで入ります。</p>
        ${Array.from({length: PERIOD_COUNT}, (_, i) => row(i + 1)).join('')}
      </div>
    </div>`;
}

/** 欄から読む：{days, periodCount, periods, periodEnds}（何限までより後の時限は入れない） */
export function readLayout(root = document) {
  const box = root.matches?.('[data-layout]') ? root : root.querySelector('[data-layout]');
  if (!box) return {};
  const days = Number(box.querySelector('[data-tl-days]:checked')?.value) || 5;
  const periodCount = Number(box.querySelector('[data-tl-count]')?.value) || 5;
  const periods = {};
  const periodEnds = {};
  for (let i = 1; i <= periodCount; i++) {
    const s = box.querySelector(`[data-tl-start="${i}"]`)?.value;
    const e = box.querySelector(`[data-tl-end="${i}"]`)?.value;
    if (s) periods[i] = s;
    if (s && e) periodEnds[i] = e;
  }
  return {days, periodCount, periods, periodEnds};
}

/**
 * 同じ大学で 2 人以上が使っている時間割の型を、決めていない欄に入れる（v0.43.0。IPC catalog.layout。
 * 大学のサイトを決めていない・共有をオフにした・まだだれもいないときは何もしない）。自分で触った欄は変えない
 */
export async function fillShared() {
  const boxes = [...document.querySelectorAll('[data-layout][data-tl-unset]:not([data-tl-asked])')];
  if (!boxes.length) return;
  for (const b of boxes) b.dataset.tlAsked = '1';
  let shared = null;
  try {
    shared = (await window.daigaku?.['catalog.layout']?.())?.shared ?? null;
  } catch {
    shared = null;
  }
  if (!shared?.layout) return;
  const {days, count, starts, ends} = shared.layout;
  for (const box of boxes) {
    if (!box.isConnected || box.dataset.tlTouched) continue;
    const radio = box.querySelector(`[data-tl-days][value="${days}"]`);
    if (radio) radio.checked = true;
    box.querySelector('[data-tl-count]').value = String(count);
    for (let i = 1; i <= PERIOD_COUNT; i++) {
      box.querySelector(`[data-tl-start="${i}"]`).value = starts[i] ?? '';
      box.querySelector(`[data-tl-end="${i}"]`).value = ends?.[i] ?? '';
      box.querySelector(`[data-tl-row="${i}"]`).hidden = i > count;
    }
    const note = box.querySelector('.tl-share');
    note.textContent = `同じ大学の ${shared.n} 人が使っている時間割を入れました。違っていたら直してから保存してください。`;
    note.hidden = false;
  }
}

const toMin = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const hm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// 型を選ぶと時刻を入れる・何限までで行を出し入れする・始まりを入れたら終わりを前の時限と同じ長さで入れる
document.addEventListener('change', (e) => {
  const box = e.target.closest?.('[data-layout]');
  if (!box) return;
  if (e.isTrusted) box.dataset.tlTouched = '1'; // 自分で触った欄は、同じ大学の型で上書きしない
  if (e.target.matches('[data-tl-preset]')) {
    const t = presetTimes(e.target.value);
    if (!t) return;
    for (let i = 1; i <= PERIOD_COUNT; i++) {
      box.querySelector(`[data-tl-start="${i}"]`).value = t.starts[i] ?? '';
      box.querySelector(`[data-tl-end="${i}"]`).value = t.ends[i] ?? '';
    }
  } else if (e.target.matches('[data-tl-count]')) {
    const n = Number(e.target.value);
    for (const r of box.querySelectorAll('[data-tl-row]')) r.hidden = Number(r.dataset.tlRow) > n;
  } else if (e.target.matches('[data-tl-start]')) {
    const i = Number(e.target.dataset.tlStart);
    const end = box.querySelector(`[data-tl-end="${i}"]`);
    if (!e.target.value || end.value) return;
    // 長さ：ほかの時限で始まりと終わりがそろっている所から。なければ 90 分
    let len = 90;
    for (let j = 1; j <= PERIOD_COUNT; j++) {
      const s = box.querySelector(`[data-tl-start="${j}"]`)?.value;
      const f = box.querySelector(`[data-tl-end="${j}"]`)?.value;
      if (j !== i && s && f && toMin(f) > toMin(s)) {
        len = toMin(f) - toMin(s);
        break;
      }
    }
    end.value = hm(Math.min(toMin(e.target.value) + len, 23 * 60 + 59));
  }
});
