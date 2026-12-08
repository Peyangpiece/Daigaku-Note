// PDF の編集画面：投げ縄ペン（ショップの品。筆箱に入れて持つ）。Viewer のメソッド（viewer.js が prototype に足す。this は Viewer）
// - なぞって囲むと、囲んだ中の書き込みを選ぶ：ペンの線（点の半分以上が中）と、ほかの注釈（真ん中が中）
// - 選んだものは、囲みの四角の中をつかんでまとめて動かす・「消す」（Delete でも）。取り消しは 1 手にまとめる
// - 選択の道具の四角とちがい、ペンの線も選べる（手書きの字・図を動かす）
import {encodePoints} from '../../../shared/ink.js';
import {SVG_NS} from './shared.js';

/** 囲みの点の間引き（画面の px） */
const LASSO_GAP = 2;
/** ペンの線を選ぶ：中にある点の割合がこれ以上 */
const INK_INSIDE = 0.5;
/** 囲みの四角のまわりの余白（px） */
const BOX_PAD = 6;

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
    if (e.target.closest('.lasso-box__del')) return; // 「消す」は押したときに（click）
    // ペンを使ったあとの指：囲まずに、1 本指でスクロールする（ペンと同じ）
    if (e.pointerType === 'touch' && this.penSeen) {
      if (!this.lasso && !this.lassoDrag) this.pan = {pointer: e.pointerId, x: e.clientX, y: e.clientY};
      return;
    }
    e.preventDefault();
    this.finishEdit();
    this.select(null);
    const sel = this.lassoSel;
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
      sel.el.innerHTML = '<button type="button" class="btn btn--small btn--danger lasso-box__del">消す</button>';
      sel.el.querySelector('button').addEventListener('click', () => this.removeLassoPicked());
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

  /** 選んだものをつかむ */
  grabLasso(e) {
    const sel = this.lassoSel;
    this.lassoDrag = {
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

  /** 離した：動かした分を注釈に書き込んで保存する（1 手） */
  endLassoDrag() {
    const d = this.lassoDrag;
    this.lassoDrag = null;
    if (!d.moved) return;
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
    if (this.lassoDrag) {
      for (const g of this.lassoDrag.before) if (g.a.kind === 'ink') g.a.el.removeAttribute('transform');
      this.lassoDrag = null;
    }
    this.lassoSel?.el?.remove();
    this.lassoSel = null;
  }
};
