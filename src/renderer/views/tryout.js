// ショップの詳細ページの「試し書き」（SPEC §15）。お店に置いてある試し書きの紙のように、罫線のある白い正方形の付箋に書ける。
// 付箋は木のメモトレー（縁を残して彫ったくぼみ）に載せてある。
// ボールペン：白紙の付箋に、ペンの色・太さ・書き味（筆圧で太さが変わる。shared/ink.js）で書く。太さは 0.3・0.5・0.7 から選べる。
// マーカー・文字隠しペン：付箋の真ん中に「パレットノート」と印字してあり、その上に引ける。
// 赤シート：文字隠しペンと、赤シートで消える色（赤・橙・桃）のボールペンでは、付箋の横に置く（shared/stationery.js の needsRedSheet）。
//   ドラッグで動かして付箋に重ねると、重なったところだけ「赤シートを通した見え方」の写し（.ts-seen）に切り替わる。
//   写しは線ごとに描き分ける（seenSvg）：文字隠しペンの線は不透明の黒（下の字はまったく見えない）、赤シートで消える色
//   （赤・橙・桃。fadesUnderRedSheet）のボールペンの線は描かない（完全に消える）、ほかの色の線は黒っぽく残る。
//   紙は白・罫線は薄い灰色・印字は黒で、その上に赤シートの赤を乗算で重ねる（編集画面の赤シートと同じ色）。
//   色の計算（フィルタ）だけで見え方を作ると、線のふちや色によって字や線がうっすら透けるため、描き分けて確実に隠す
// 付箋の右下はめくれていて、押すか左上へ引くと、はがれて下の新しい紙になる。書いた線はこの画面を開いている間だけ覚える（保存しない）
import {esc} from '../ui-kit.js';
import {createCapture, drawMode, smoothOf, streamlineOf, strokePath, syntheticMove} from '../../shared/ink.js';
import {PEN_SIZES, TOOL_TYPES, fadesUnderRedSheet, heldPen, itemOf, needsRedSheet} from '../../shared/stationery.js';

const SIZE = 300; // 付箋の座標（75mm 角の付箋を 1 = 0.25mm で）
const RULE = {top: 38, gap: 28}; // 罫線の位置（7mm おき）
const PEN_SCALE = 1.6; // ペンの太さ（pt）→ 付箋の座標（1pt ≒ 0.35mm）。見やすいよう少しだけ太く
const MARKER_SCALE = 2.4; // マーカーの太さ（pt）→ 付箋の座標
const HIDER_WIDTH = 24; // 文字隠しペンの太さ（印字の字の高さより少し太い）
const CURL = 26; // めくれた角の大きさ（px）
const PEEL_MS = 450;

// 品ごとの書いた線と選んだ芯（この画面を開いている間だけ。描き直しても消えない）
const notes = new Map();
const noteOf = (id) => {
  if (!notes.has(id)) notes.set(id, {ink: [], refill: null, size: null});
  return notes.get(id);
};
let sheetAt = {x: 0, y: 0}; // 赤シートを動かした量（px）

/** 書く線の色・太さ・書き方。多機能ペンは選んだ芯（シャープも） */
function inkOf(item) {
  if (item.type === 'pen') {
    // 太さは試し書きで選んだ太さ（はじめは品のはじめの太さ）、書き味は型番のもの（PDF の編集画面と同じ。shared/stationery.js の heldPen）
    const h = heldPen(item, noteOf(item.id).refill, noteOf(item.id).size);
    return {kind: 'pen', color: h.color, width: h.width * PEN_SCALE, feel: h.feel};
  }
  if (item.type === 'marker') return {kind: 'line', color: item.color, width: item.width * MARKER_SCALE};
  return {kind: 'line', color: item.color, width: HIDER_WIDTH, hider: true};
}

/** 付箋の紙：地の色・罫線・（マーカー・文字隠しペンは）真ん中の「パレットノート」 */
function paper(item) {
  const lines = [];
  for (let y = RULE.top; y < SIZE - 6; y += RULE.gap) lines.push(`<path d="M0 ${y}H${SIZE}"/>`);
  const word =
    item.type === 'pen'
      ? ''
      : `<text class="ts-word" x="${SIZE / 2}" y="${RULE.top + RULE.gap * 5 - 6}" text-anchor="middle">パレットノート</text>`;
  return `<rect class="ts-ground" width="${SIZE}" height="${SIZE}"/><g class="ts-rules">${lines.join('')}</g>${word}`;
}

/** 赤シートを通した紙：白い地・薄い罫線・黒い印字（赤シートの赤を乗算で重ねると、地は赤、印字は黒に見える） */
function paperSeen(item) {
  return paper(item)
    .replace('class="ts-ground"', 'fill="#fff"')
    .replace('class="ts-rules"', 'stroke="#d0d0d0" stroke-width="0.8"');
}

const linePath = (points) => {
  const d = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  return points.length > 1 ? d : `${d}l0.1 0`;
};
/** 線の SVG（ボールペンは塗りつぶした輪郭、マーカー・文字隠しペンは太さの決まった線を乗算で） */
function strokeSvg(ink, points, pressure) {
  if (ink.kind === 'pen')
    return `<path fill="${ink.color}" d="${strokePath(points, ink.width, {pressure, feel: ink.feel})}"/>`;
  return `<path class="ts-hl" stroke="${ink.color}" stroke-width="${ink.width}" d="${linePath(points)}"/>`;
}
/**
 * 赤シートを通したときの線：文字隠しペンは不透明の黒（下の字を完全に隠す）、赤シートで消える色のボールペンは描かない
 * （完全に消える）、ほかのボールペン（黒・青・シャープなど）は黒っぽく残る。マーカーは明るい色なので描かない
 */
function seenSvg(ink, points, pressure) {
  if (ink.hider) return `<path class="ts-cover" stroke-width="${ink.width}" d="${linePath(points)}"/>`;
  if (ink.kind !== 'pen' || fadesUnderRedSheet(ink.color)) return '';
  return `<path fill="#1a1a1a" d="${strokePath(points, ink.width, {pressure, feel: ink.feel})}"/>`;
}

/** 試し書きの欄（道具の詳細ページ。ペンケースには出さない） */
export function tryout(item) {
  if (!TOOL_TYPES.includes(item.type) || item.type === 'lasso' || item.type === 'ai') return ''; // 投げ縄ペンは書かない（試し書きなし）
  const note = noteOf(item.id);
  const sheet = needsRedSheet(item);
  const refills = item.refills
    ? `<div class="ts-refills" role="group" aria-label="書く芯">${item.refills
        .map((r) => {
          const on = r.id === (note.refill ?? item.refills[0].id);
          return `<button type="button" class="shop-chip${on ? ' is-on' : ''}" data-try="refill" data-id="${esc(r.id)}" aria-pressed="${on}"><span class="ts-refills__dot" style="background:${r.color}"></span>${esc(r.name)}</button>`;
        })
        .join('')}</div>`
    : '';
  // 太さ（ペンだけ）：0.3・0.5・0.7 を切り替えて書ける
  const size = item.type === 'pen' ? heldPen(item, note.refill, note.size).size : null;
  const sizes = size
    ? `<div class="ts-refills ts-sizes" role="group" aria-label="太さ">${PEN_SIZES.map(
        (s) =>
          `<button type="button" class="shop-chip${s === size ? ' is-on' : ''}" data-try="size" data-id="${s}" aria-pressed="${s === size}">${s} mm</button>`
      ).join('')}</div>`
    : '';
  const fading = item.refills?.filter((r) => !r.sharp && fadesUnderRedSheet(r.color)).map((r) => esc(r.name));
  const what =
    item.type === 'hider'
      ? '赤シートを付箋に重ねると、塗ったところが黒くなって字が読めなくなります。'
      : fading
        ? `赤シートを付箋に重ねると、${fading.join('・')}の線は見えなくなります（ほかの芯の線は見えたままです）。`
        : '赤シートを付箋に重ねると、このインクの線は見えなくなります。';
  requestAnimationFrame(syncAll); // 描き直したあと、赤シートが付箋に重なっていれば写しを出す
  return `<section class="fb-try" data-try-box="${esc(item.id)}" aria-label="試し書き">
    <h3 class="fb-detail__sub">試し書き</h3>
    ${refills}${sizes}
    <div class="ts-desk${sheet ? ' ts-desk--sheet' : ''}">
      <div class="ts-tray" aria-hidden="true"><div class="ts-tray__well"></div></div>
      <div class="ts-pad">
        <div class="ts-under" aria-hidden="true"><svg viewBox="0 0 ${SIZE} ${SIZE}">${paper(item)}</svg></div>
        <div class="ts-note">
          <svg class="ts-paper" viewBox="0 0 ${SIZE} ${SIZE}" role="img" aria-label="試し書きの付箋（なぞると書けます）">
            ${paper(item)}<g class="ts-ink">${note.ink.map((x) => x.html).join('')}</g>
          </svg>
          ${sheet ? `<svg class="ts-seen" viewBox="0 0 ${SIZE} ${SIZE}" aria-hidden="true">${paperSeen(item)}<g class="ts-seen-ink">${note.ink.map((x) => x.seen).join('')}</g></svg>` : ''}
        </div>
        <button type="button" class="ts-curl" data-try="peel" aria-label="付箋をはがして新しい紙にする" title="押すか左上へ引くと、はがして新しい紙になります"><span class="ts-curl__flap"></span></button>
      </div>
      ${sheet ? `<div class="ts-sheet" role="img" aria-label="赤シート（ドラッグで動かせます）" style="transform:translate(${sheetAt.x}px, ${sheetAt.y}px)"><span>赤シート</span></div>` : ''}
    </div>
    ${sheet ? `<p class="muted fb-try__hint">${what}</p>` : ''}
  </section>`;
}

// ---- 赤シートと付箋の重なり：重なったところだけ「赤シートを通した見え方」の写しを見せる ----
function sync(box) {
  const seen = box.querySelector('.ts-seen');
  const sheet = box.querySelector('.ts-sheet');
  if (!seen || !sheet) return;
  const n = box.querySelector('.ts-note').getBoundingClientRect();
  const s = sheet.getBoundingClientRect();
  const left = Math.max(n.left, s.left) - n.left,
    top = Math.max(n.top, s.top) - n.top,
    right = n.right - Math.min(n.right, s.right),
    bottom = n.bottom - Math.min(n.bottom, s.bottom);
  const on = left + right < n.width && top + bottom < n.height;
  seen.style.display = on ? 'block' : 'none';
  if (on) seen.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
}
function syncAll() {
  for (const box of document.querySelectorAll('[data-try-box]')) sync(box);
}
window.addEventListener('resize', syncAll);

// ---- 書く ----
let drawing = null;
const toPaper = (e, rect) => [
  ((e.clientX - rect.left) * SIZE) / rect.width,
  ((e.clientY - rect.top) * SIZE) / rect.height
];

document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const svg = e.target.closest('.fb-try .ts-paper');
  if (svg) return startInk(e, svg);
  const curl = e.target.closest('.fb-try .ts-curl');
  if (curl) return startPeel(e, curl);
  const sheet = e.target.closest('.fb-try .ts-sheet');
  if (sheet) return startSheet(e, sheet);
});

function startInk(e, svg) {
  const box = svg.closest('[data-try-box]');
  const item = itemOf(box.dataset.tryBox);
  if (!item || box.querySelector('.ts-pad.is-peeling')) return;
  e.preventDefault();
  const ink = inkOf(item);
  const group = svg.querySelector('.ts-ink');
  group.insertAdjacentHTML('beforeend', '<path/>');
  const seenGroup = box.querySelector('.ts-seen-ink'); // 赤シートを通した写し（赤シートのない品は null）
  if (seenGroup) seenGroup.insertAdjacentHTML('beforeend', '<g></g>');
  const d = {
    id: item.id,
    ink,
    el: group.lastElementChild,
    rect: svg.getBoundingClientRect(),
    pressure: drawMode(item, e.pointerType), // 筆圧を使わないペンは 'even'
    cap: createCapture({
      minGap: 0.4,
      streamline: streamlineOf(ink.feel, e.pointerType),
      smooth: smoothOf(e.pointerType, 0.4)
    }),
    frame: 0
  };
  const add = (ev) => {
    const [x, y] = toPaper(ev, d.rect);
    d.cap.add(x, y, d.pressure === true ? (ev.pressure > 0 ? ev.pressure : 0.5) : 0.5);
  };
  // 書いている間の線（書いた点だけを描く）
  const draw = () => {
    d.frame = 0;
    const pts = d.cap.points; // 書いた点だけを描く（今の位置までの直線は足さない。v0.16.28）
    d.el.outerHTML = strokeSvg(d.ink, pts, d.pressure);
    d.el = group.lastElementChild;
    if (seenGroup) seenGroup.lastElementChild.innerHTML = seenSvg(d.ink, pts, d.pressure);
  };
  add(e);
  draw();
  svg.setPointerCapture(e.pointerId);
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId || syntheticMove(ev)) return; // 押していない合成の動きは線に入れない
    for (const c of ev.getCoalescedEvents?.() ?? [ev]) add(c);
    d.frame ||= requestAnimationFrame(draw);
  };
  const end = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    svg.removeEventListener('pointermove', move);
    svg.removeEventListener('pointerup', end);
    svg.removeEventListener('pointercancel', end);
    cancelAnimationFrame(d.frame);
    const [x, y] = toPaper(ev, d.rect);
    const points = d.cap.finish(x, y, d.pressure === true ? (ev.pressure > 0 ? ev.pressure : 0.5) : 0.5);
    const html = strokeSvg(d.ink, points, d.pressure);
    const seen = seenSvg(d.ink, points, d.pressure);
    d.el.outerHTML = html;
    if (seenGroup) seenGroup.lastElementChild.outerHTML = seen || '<g></g>';
    noteOf(d.id).ink.push({html, seen});
    drawing = null;
  };
  drawing = d;
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
}

// ---- はがす：右下のめくれた角を押す・左上へ引く ----
function peel(box) {
  const pad = box.querySelector('.ts-pad');
  if (!pad || pad.classList.contains('is-peeling') || drawing) return;
  pad.classList.add('is-peeling');
  const fast = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  setTimeout(
    () => {
      noteOf(box.dataset.tryBox).ink = [];
      pad.querySelector('.ts-ink').innerHTML = '';
      const seenInk = pad.querySelector('.ts-seen-ink');
      if (seenInk) seenInk.innerHTML = '';
      pad.classList.add('is-fresh'); // 動きを止めて元の場所へ戻す（下の新しい紙と入れ替わったように見える）
      pad.classList.remove('is-peeling');
      pad.style.removeProperty('--curl');
      void pad.offsetWidth;
      pad.classList.remove('is-fresh');
    },
    fast ? 0 : PEEL_MS
  );
}

function startPeel(e, curl) {
  e.preventDefault();
  const box = curl.closest('[data-try-box]');
  const pad = curl.closest('.ts-pad');
  const w = pad.getBoundingClientRect().width;
  const x0 = e.clientX,
    y0 = e.clientY;
  let size = CURL;
  let moved = false;
  pad.classList.add('is-pulling');
  curl.setPointerCapture(e.pointerId);
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const dx = x0 - ev.clientX,
      dy = y0 - ev.clientY;
    if (Math.hypot(dx, dy) > 6) moved = true;
    // 左上（角から紙の中へ）へ引いた分だけ、めくれが大きくなる
    size = Math.min(w * 0.7, CURL + Math.max(0, (dx + dy) / Math.SQRT2));
    pad.style.setProperty('--curl', `${size}px`);
  };
  const end = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    curl.removeEventListener('pointermove', move);
    curl.removeEventListener('pointerup', end);
    curl.removeEventListener('pointercancel', end);
    pad.classList.remove('is-pulling');
    if (ev.type === 'pointerup' && (!moved || size > w * 0.35)) peel(box);
    else pad.style.removeProperty('--curl');
  };
  curl.addEventListener('pointermove', move);
  curl.addEventListener('pointerup', end);
  curl.addEventListener('pointercancel', end);
}

// ---- 赤シートを動かす（付箋の机の中で） ----
function startSheet(e, sheet) {
  e.preventDefault();
  const box = sheet.closest('[data-try-box]');
  const desk = sheet.closest('.ts-desk').getBoundingClientRect();
  const r = sheet.getBoundingClientRect();
  const base = {x: r.left - sheetAt.x, y: r.top - sheetAt.y}; // 動かす前（translate 0）の位置
  const start = {...sheetAt, cx: e.clientX, cy: e.clientY};
  const keep = 60; // 机の外へ出しても、この幅は机の中に残す
  sheet.setPointerCapture(e.pointerId);
  sheet.classList.add('is-dragging');
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const x = start.x + ev.clientX - start.cx,
      y = start.y + ev.clientY - start.cy;
    sheetAt = {
      x: Math.min(desk.right - keep - base.x, Math.max(desk.left + keep - r.width - base.x, x)),
      y: Math.min(desk.bottom - keep - base.y, Math.max(desk.top - base.y, y))
    };
    sheet.style.transform = `translate(${sheetAt.x}px, ${sheetAt.y}px)`;
    sync(box);
  };
  const end = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    sheet.classList.remove('is-dragging');
    sheet.removeEventListener('pointermove', move);
    sheet.removeEventListener('pointerup', end);
    sheet.removeEventListener('pointercancel', end);
  };
  sheet.addEventListener('pointermove', move);
  sheet.addEventListener('pointerup', end);
  sheet.addEventListener('pointercancel', end);
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('.fb-try [data-try]');
  if (!b) return;
  const box = b.closest('[data-try-box]');
  if (b.dataset.try === 'peel') {
    if (e.detail === 0) peel(box); // キーボード（Enter・スペース）。ポインタは pointerup で済ませている
  } else if (b.dataset.try === 'refill' || b.dataset.try === 'size') {
    noteOf(box.dataset.tryBox)[b.dataset.try] = b.dataset.id; // 書く芯・太さ（次に書く線から）
    for (const c of box.querySelectorAll(`[data-try="${b.dataset.try}"]`)) {
      const on = c === b;
      c.classList.toggle('is-on', on);
      c.setAttribute('aria-pressed', String(on));
    }
  }
});
