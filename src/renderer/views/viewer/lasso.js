// PDF の編集画面：投げ縄ペン（ショップの品。筆箱に入れて持つ）。Viewer のメソッド（viewer.js が prototype に足す。this は Viewer）
// - なぞって囲むと、囲んだ中の書き込みを選ぶ：ペンの線（点の半分以上が中）と、ほかの注釈（真ん中が中）
// - 選んだものは、囲みの四角の中をつかんでまとめて動かす・右下のつまみで大きさを変える・複製・色を変える・「消す」（Delete でも）。
//   どれも取り消しは 1 手にまとめる
// - 選択の道具の四角とちがい、ペンの線も選べる（手書きの字・図を動かす）
// - コピー・切り取り・貼り付けもできる（⌘C・⌘X・⌘V と、帯の「コピー」。viewer/clipboard.js。v0.32.10）
import {WIDTH_MAX, WIDTH_MIN, boundsOf, encodePoints} from '../../../shared/ink.js';
import {MOD, SVG_NS, clampSize, key} from './shared.js';

/** 囲みの点の間引き（画面の px） */
const LASSO_GAP = 2;
/** ペンの線を選ぶ：中にある点の割合がこれ以上 */
const INK_INSIDE = 0.5;
/** 囲みの四角のまわりの余白（px） */
const BOX_PAD = 6;
/** 複製をずらす量（画面の px） */
const COPY_STEP = 16;
/** 大きさの倍率の範囲 */
const SCALE_MIN = 0.2,
  SCALE_MAX = 5;
/** 色を変えるときの色（ペンの線・文字入れ・コメント・マーカー）。文字隠しと貼りものは変えない */
const COLORS = [
  ['#222222', '黒'],
  ['#d93025', '赤'],
  ['#1a5fd0', '青'],
  ['#188038', '緑'],
  ['#e37400', 'オレンジ']
];
const RECOLOR = ['ink', 'text', 'note', 'line'];

/** 点 (x, y) が多角形 poly（[[x, y]…]）の中か（偶奇の規則） */
export function inPolygon(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export const methods = {
  /** 投げ縄ペンで押した：選んだ囲みの中ならまとめて動かす。ほかは囲み始める */
  startLasso(e) {
    if (e.target.closest('.lasso-bar')) return; // 上の並びのボタンは押したときに（click）
    // ペンを使ったあとの指：囲まずに、1 本指でスクロールする（ペンと同じ）
    if (e.pointerType === 'touch' && this.penSeen) {
      if (!this.lasso && !this.lassoDrag) this.pan = {pointer: e.pointerId, x: e.clientX, y: e.clientY};
      return;
    }
    e.preventDefault();
    this.finishEdit();
    this.select(null);
    const sel = this.lassoSel;
    if (sel && e.target.closest('.lasso-box__grip')) return this.grabLasso(e, true);
    if (sel && this.inLassoBox(e)) return this.grabLasso(e);
    this.clearLasso();
    const pageEl = e.target.closest('.pdf-page');
    if (!pageEl) return;
    const p = this.pages[Number(pageEl.dataset.page) - 1];
    const box = pageEl.getBoundingClientRect();
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.classList.add('lasso-path');
    const path = document.createElementNS(SVG_NS, 'path');
    svg.append(path);
    p.el.append(svg);
    this.lasso = {pointer: e.pointerId, p, svg, path, pts: [[e.clientX - box.left, e.clientY - box.top]]};
    try {
      this.pagesEl.setPointerCapture(e.pointerId);
    } catch {
      // 指がもう離れていた
    }
  },

  moveLasso(e) {
    const l = this.lasso;
    const box = l.p.el.getBoundingClientRect();
    for (const ev of e.getCoalescedEvents?.() ?? [e]) {
      const x = ev.clientX - box.left,
        y = ev.clientY - box.top;
      const last = l.pts.at(-1);
      if (Math.hypot(x - last[0], y - last[1]) >= LASSO_GAP) l.pts.push([x, y]);
    }
    l.path.setAttribute('d', `M${l.pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`);
  },

  /** 離した：囲んだ中の書き込みを選ぶ */
  endLasso() {
    const l = this.lasso;
    this.lasso = null;
    l.svg.remove();
    if (l.pts.length < 3) return;
    const items = this.lassoHits(l.p, l.pts);
    if (!items.length) return;
    this.lassoSel = {p: l.p, items};
    this.drawLassoBox();
    this.announce?.(`${items.length} 個を選びました`);
  },

  /** ページ p の、多角形（ページの中の px）で囲んだ書き込み */
  lassoHits(p, poly) {
    const vp = p.viewport;
    const page = p.el.getBoundingClientRect();
    return [...this.annos.values()].filter((a) => {
      if (a.removed || a.page !== p.num || !a.el?.isConnected) return false;
      if (a.kind === 'stamp' && a.style.type === 'index') return false; // 付箋（インデックス）はページの端に付いたまま
      if (a.kind === 'ink') {
        const pts = a.points ?? [];
        if (!pts.length) return false;
        const step = Math.max(1, Math.floor(pts.length / 60));
        let n = 0,
          inside = 0;
        for (let i = 0; i < pts.length; i += step) {
          const [x, y] = vp.convertToViewportPoint(pts[i][0], pts[i][1]);
          n++;
          if (inPolygon(poly, x, y)) inside++;
        }
        return inside / n >= INK_INSIDE;
      }
      const r = a.el.getBoundingClientRect();
      if (!r.width && !r.height) return false;
      return inPolygon(poly, (r.left + r.right) / 2 - page.left, (r.top + r.bottom) / 2 - page.top);
    });
  },

  /** 選んだものを囲む四角（ページの中の px） */
  lassoBounds() {
    const {p, items} = this.lassoSel;
    const vp = p.viewport;
    const page = p.el.getBoundingClientRect();
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const a of items) {
      if (a.kind === 'ink') {
        const r = ((a.style.width ?? 1) * vp.scale) / 2;
        for (const [px, py] of a.points ?? []) {
          const [x, y] = vp.convertToViewportPoint(px, py);
          left = Math.min(left, x - r);
          right = Math.max(right, x + r);
          top = Math.min(top, y - r);
          bottom = Math.max(bottom, y + r);
        }
      } else {
        const b = a.el.getBoundingClientRect();
        left = Math.min(left, b.left - page.left);
        right = Math.max(right, b.right - page.left);
        top = Math.min(top, b.top - page.top);
        bottom = Math.max(bottom, b.bottom - page.top);
      }
    }
    return {left: left - BOX_PAD, top: top - BOX_PAD, right: right + BOX_PAD, bottom: bottom + BOX_PAD};
  },

  drawLassoBox() {
    const sel = this.lassoSel;
    sel.bounds = this.lassoBounds();
    if (!sel.el) {
      sel.el = document.createElement('div');
      sel.el.className = 'lasso-box';
      const colors = COLORS.map(
        ([c, name]) =>
          `<button type="button" class="lasso-bar__color" data-lasso-color="${c}" style="--swatch: ${c}" title="${name}にする" aria-label="${name}にする"></button>`
      ).join('');
      sel.el.innerHTML = `<div class="lasso-bar" role="toolbar" aria-label="選んだもの">
          <button type="button" class="btn btn--small" data-lasso="clip" title="コピー（${key(MOD, 'C')}）。貼るのは、投げ縄ペンを持っているときの下の帯の「貼り付け」か ${key(MOD, 'V')}">コピー</button>
          <button type="button" class="btn btn--small" data-lasso="copy">複製</button>
          ${sel.items.some((a) => RECOLOR.includes(a.kind)) ? `<span class="lasso-bar__colors">${colors}</span>` : ''}
          <button type="button" class="btn btn--small btn--danger" data-lasso="del">消す</button>
        </div><span class="lasso-box__grip" title="大きさを変える"></span>`;
      sel.el.querySelector('.lasso-bar').addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.lasso === 'del') this.removeLassoPicked();
        else if (b.dataset.lasso === 'copy') this.copyLassoPicked();
        else if (b.dataset.lasso === 'clip') this.copyLassoToClip();
        else if (b.dataset.lassoColor) this.recolorLassoPicked(b.dataset.lassoColor);
      });
      sel.p.el.append(sel.el);
    }
    const b = sel.bounds;
    Object.assign(sel.el.style, {
      left: `${b.left}px`,
      top: `${b.top}px`,
      width: `${b.right - b.left}px`,
      height: `${b.bottom - b.top}px`,
      transform: ''
    });
  },

  inLassoBox(e) {
    const r = this.lassoSel.el?.getBoundingClientRect();
    return !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  },

  /** 選んだものをつかむ。resize が真なら右下のつまみ（大きさを変える） */
  grabLasso(e, resize = false) {
    const sel = this.lassoSel;
    this.lassoDrag = {
      resize,
      f: 1,
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      dx: 0,
      dy: 0,
      moved: false,
      before: sel.items.map((a) => ({
        a,
        snap: this.snap(a),
        left: parseFloat(a.el.style?.left),
        top: parseFloat(a.el.style?.top)
      }))
    };
    try {
      this.pagesEl.setPointerCapture(e.pointerId);
    } catch {
      // 指がもう離れていた
    }
  },

  /** 動かす量（画面の px）→ PDF の量 */
  lassoPdfDelta(dx, dy) {
    const vp = this.lassoSel.p.viewport;
    const [x0, y0] = vp.convertToPdfPoint(0, 0);
    const [x1, y1] = vp.convertToPdfPoint(dx, dy);
    return [x1 - x0, y1 - y0];
  },

  moveLassoDrag(e) {
    const d = this.lassoDrag;
    const sel = this.lassoSel;
    const vp = sel.p.viewport;
    const b = sel.bounds;
    if (d.resize) return this.resizeLassoDrag(e);
    // ページの外へは出さない（囲みの四角がページに収まる分だけ）
    const dx = Math.min(Math.max(e.clientX - d.x, -b.left - BOX_PAD), vp.width - b.right + BOX_PAD);
    const dy = Math.min(Math.max(e.clientY - d.y, -b.top - BOX_PAD), vp.height - b.bottom + BOX_PAD);
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    d.dx = dx;
    d.dy = dy;
    const [px, py] = this.lassoPdfDelta(dx, dy);
    for (const g of d.before) {
      if (g.a.kind === 'ink') g.a.el.setAttribute('transform', `translate(${px} ${py})`);
      else {
        g.a.el.style.left = `${g.left + dx}px`;
        g.a.el.style.top = `${g.top + dy}px`;
      }
    }
    sel.el.style.transform = `translate(${dx}px, ${dy}px)`;
    if (d.before.some((g) => g.a.kind === 'mask')) this.syncCovers();
  },

  /** 右下のつまみを引いている：囲みの左上を止めて、縦横同じ倍率で大きさを変えて見せる */
  resizeLassoDrag(e) {
    const d = this.lassoDrag;
    const sel = this.lassoSel;
    const vp = sel.p.viewport;
    const b = sel.bounds;
    const w = b.right - b.left,
      h = b.bottom - b.top;
    let f = Math.max((w + e.clientX - d.x) / w, (h + e.clientY - d.y) / h);
    // ページの外へははみ出さない。ただし、もう端に届いている（囲みのふちの余白がページの外に出ている）ときに、外へ引くと
    // 上限が 1 より小さくなって縮んでいたので、上限は 1 より下げない（v0.32.9）
    const room = Math.min((vp.width + BOX_PAD - b.left) / w, (vp.height + BOX_PAD - b.top) / h);
    f = Math.min(f, Math.max(1, room));
    f = Math.min(SCALE_MAX, Math.max(SCALE_MIN, f));
    if (!d.moved && Math.abs(f - 1) < 0.02) return;
    d.moved = true;
    d.f = f;
    const [ax, ay] = vp.convertToPdfPoint(b.left, b.top);
    for (const g of d.before) {
      if (g.a.kind === 'ink')
        g.a.el.setAttribute('transform', `translate(${ax} ${ay}) scale(${f}) translate(${-ax} ${-ay})`);
      else {
        g.a.el.style.transformOrigin = `${b.left - g.left}px ${b.top - g.top}px`;
        g.a.el.style.transform = `scale(${f})`;
      }
    }
    sel.el.style.transformOrigin = '0 0';
    sel.el.style.transform = `scale(${f})`;
  },

  /** 大きさを変え終えた：左上を止めて f 倍にした形を書き込んで保存する（1 手） */
  endLassoResize(d) {
    const sel = this.lassoSel;
    const vp = sel.p.viewport;
    const f = d.f;
    const [ax, ay] = vp.convertToPdfPoint(sel.bounds.left, sel.bounds.top);
    const at = (x, y) => [ax + (x - ax) * f, ay + (y - ay) * f];
    const steps = d.before.map(({a, snap}) => {
      if (a.kind === 'ink') {
        a.el.removeAttribute('transform');
        const width = Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, a.style.width * f));
        a.points = (a.points ?? []).map(([x, y, pr]) => [...at(x, y), pr]);
        a.body = encodePoints(a.points);
        a.style = {...a.style, width};
        a.rect = boundsOf(a.points, width);
        this.applyStyle(a);
      } else {
        a.el.style.transform = '';
        a.el.style.transformOrigin = '';
        const [x, y] = at(a.rect.x, a.rect.y);
        // コメントはアイコンの大きさのまま（置く場所だけ）
        a.rect = a.kind === 'note' ? {...a.rect, x, y} : {x, y, w: a.rect.w * f, h: a.rect.h * f};
        if (a.kind === 'text') a.style = {...a.style, size: clampSize(a.style.size * f)};
        if (a.kind === 'stamp' && a.style.type === 'memo') a.style = {...a.style, size: clampSize(a.style.size * f)};
        if (a.kind === 'text') this.renderText(a);
        this.applyStyle(a);
        this.place(a);
        if (a.kind === 'text') this.measure?.(a);
      }
      this.scheduleSave(a, 0);
      return {key: a.key, before: snap, after: this.snap(a)};
    });
    this.recordGroup(steps);
    if (d.before.some((g) => g.a.kind === 'mask')) this.syncCovers();
    this.drawLassoBox();
  },

  /** 離した：動かした分を注釈に書き込んで保存する（1 手） */
  endLassoDrag() {
    const d = this.lassoDrag;
    this.lassoDrag = null;
    if (!d.moved) return;
    if (d.resize) return this.endLassoResize(d);
    const [px, py] = this.lassoPdfDelta(d.dx, d.dy);
    const steps = d.before.map(({a, snap}) => {
      if (a.kind === 'ink') {
        a.el.removeAttribute('transform');
        a.points = (a.points ?? []).map(([x, y, pr]) => [x + px, y + py, pr]);
        a.body = encodePoints(a.points);
        a.rect = {...a.rect, x: a.rect.x + px, y: a.rect.y + py};
        this.applyStyle(a);
      } else {
        a.rect = {...a.rect, x: a.rect.x + px, y: a.rect.y + py};
        this.place(a);
      }
      this.scheduleSave(a, 0);
      return {key: a.key, before: snap, after: this.snap(a)};
    });
    this.recordGroup(steps);
    if (d.before.some((g) => g.a.kind === 'mask')) this.syncCovers();
    this.drawLassoBox();
  },

  /** 選んだものの複製を、少し右下にずらして作り、複製のほうを選ぶ（1 手） */
  copyLassoPicked() {
    const sel = this.lassoSel;
    if (!sel) return;
    const [px, py] = this.lassoPdfDelta(COPY_STEP, COPY_STEP);
    const made = sel.items
      .filter((a) => !a.removed)
      .map((a) => {
        const s = this.snap(a);
        const shift = (x, y) => [x + px, y + py];
        if (a.kind === 'ink') s.body = encodePoints((a.points ?? []).map(([x, y, pr]) => [...shift(x, y), pr]));
        s.rect = {...s.rect, x: s.rect.x + px, y: s.rect.y + py};
        const b = this.addAnno({key: `k${this.seq++}`, id: null, ...s});
        this.scheduleSave(b, 0);
        return b;
      });
    if (!made.length) return;
    this.recordGroup(made.map((a) => ({key: a.key, before: null, after: this.snap(a)})));
    if (made.some((a) => a.kind === 'mask')) this.syncCovers();
    const p = sel.p;
    this.clearLasso();
    this.lassoSel = {p, items: made};
    this.drawLassoBox();
    this.announce?.(`${made.length} 個を複製しました`);
  },

  /** 選んだものの色を変える（ペンの線・文字入れ・コメント・マーカー。1 手） */
  recolorLassoPicked(color) {
    const sel = this.lassoSel;
    if (!sel) return;
    const steps = [];
    for (const a of sel.items) {
      if (a.removed || !RECOLOR.includes(a.kind) || a.style.color === color) continue;
      const before = this.snap(a);
      const style = {...a.style, color};
      if (a.kind === 'text') delete style.runs; // 一部だけの色も、選んだ色にそろえる
      a.style = style;
      if (a.kind === 'text') this.renderText(a);
      this.applyStyle(a);
      this.scheduleSave(a, 0);
      steps.push({key: a.key, before, after: this.snap(a)});
    }
    this.recordGroup(steps);
  },

  /** 選んだものを消す（1 手） */
  removeLassoPicked() {
    const sel = this.lassoSel;
    if (!sel) return;
    const list = sel.items.filter((a) => !a.removed);
    this.clearLasso();
    if (!list.length) return;
    this.recordGroup(list.map((a) => ({key: a.key, before: this.snap(a), after: null})));
    for (const a of list) this.removeAnno(a, false);
    this.announce?.(`${list.length} 個を消しました`);
  },

  /** 投げ縄で選んだのをやめる */
  clearLasso() {
    if (this.lasso) {
      this.lasso.svg.remove();
      this.lasso = null;
    }
    this.dropLassoDrag();
    this.lassoSel?.el?.remove();
    this.lassoSel = null;
  },

  /**
   * 動かしかけ・大きさを変えかけを取りやめ、元の場所・大きさに戻して見せる（保存はしていない）。
   * 前は文字入れ・コメントなどの位置（left・top）を戻さず、動かしかけの所に見えたままだった（v0.32.9）
   */
  dropLassoDrag() {
    const d = this.lassoDrag;
    if (!d) return;
    this.lassoDrag = null;
    for (const g of d.before) {
      if (g.a.kind === 'ink') g.a.el.removeAttribute('transform');
      else {
        g.a.el.style.transform = '';
        g.a.el.style.transformOrigin = '';
        if (Number.isFinite(g.left)) g.a.el.style.left = `${g.left}px`;
        if (Number.isFinite(g.top)) g.a.el.style.top = `${g.top}px`;
      }
    }
    if (this.lassoSel?.el) {
      this.lassoSel.el.style.transform = '';
      this.lassoSel.el.style.transformOrigin = '';
    }
    if (d.before.some((g) => g.a.kind === 'mask')) this.syncCovers();
  }
};
