// PDF の編集画面：ページの描画と拡大（pdf.js・ピンチ・見えているページだけ描く）。Viewer のメソッド（viewer.js が prototype に足す。this は Viewer）
import * as pdfjs from '../../../../node_modules/pdfjs-dist/legacy/build/pdf.min.mjs';
import {CSS_UNITS} from '../../desk-tools.js';
import {
  api,
  canvasScale,
  ZOOMS,
  clampZoom,
  MAX_CANVAS_PIXELS,
  PINCH_IDLE,
  PINCH_SPEED,
  INDEX_W,
  INDEX_OVER
} from './shared.js';
import {covers, seenBox} from './seen-box.js';

// iPad：動かすのをやめてから、新しく見えたページの絵を描き始めるまで（ms）
const RENDER_IDLE = 150;
// ペンの線の写し（inkSnap）の大きさの上限（画素の数）と、拡大のあとに残しておく時間（ms）
const SNAP_PX = 3e6;
const SNAP_KEEP = 2500;
const pathCache = new WeakMap(); // ペンの線の要素 → {d, path}（拡大のたびに線の形を読み直さない）
const pathOf = (el) => {
  const d = el.getAttribute('d');
  let c = pathCache.get(el);
  if (c?.d !== d) pathCache.set(el, (c = {d, path: new Path2D(d)}));
  return c.path;
};

export const methods = {
  // ---- 表示 ----
  fitZoom() {
    const first = this.pages[0]?.page.getViewport({scale: CSS_UNITS});
    if (!first) return 1;
    // ページの右の端からはみ出す付箋（インデックス）の分も、左右に空けておく（ページは真ん中に置く）。
    // 開いたままの筆箱の分（右の余白）は使えない
    const cs = getComputedStyle(this.pagesEl);
    const avail = this.pagesEl.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 32;
    const tab = (INDEX_W - INDEX_OVER) * CSS_UNITS * 2;
    const n = this.spread ? 2 : 1; // 見開きは 2 ページ分の幅に合わせる
    return Math.min(2, Math.max(0.5, Math.floor((avail / (first.width * n + tab)) * 100) / 100));
  },

  /** 1 ページの大きさを今の拡大率に合わせる（描き直しは見えているときだけ。ノートに足したページにも使う） */
  sizePage(p) {
    p.viewport = p.page.getViewport({scale: this.zoom * CSS_UNITS});
    p.el.style.width = `${Math.floor(p.viewport.width)}px`;
    p.el.style.height = `${Math.floor(p.viewport.height)}px`;
    p.el.style.setProperty('--scale-factor', String(p.viewport.scale)); // pdf.js の文字の層が字の大きさに使う
    p.el.style.setProperty('--total-scale-factor', String(p.viewport.scale));
    p.ink.setAttribute('transform', `matrix(${p.viewport.transform.join(',')})`);
    p.rendered = false;
    if (p.visible) this.renderPage(p);
  },

  layout(keepAnchor = true) {
    // 拡大率を変えても見ていた場所を保つ
    const anchor = keepAnchor ? this.pages.find((p) => p.el.getBoundingClientRect().bottom > 0) : null;
    const before = anchor?.el.getBoundingClientRect();
    const frac = before && before.height ? -before.top / before.height : 0;
    for (const p of this.pages) this.sizePage(p);
    this.sizeAddPage?.();
    for (const a of this.annos.values()) this.place(a);
    if (this.sheet) this.syncCovers();
    if (this.ruler) this.drawRuler();
    this.drawFind?.(); // 検索で見つけた所の印も、拡大率に合わせて描き直す
    this.$('zoom-label').textContent = `${Math.round(this.zoom * 100)}%`;
    if (anchor && frac > 0) {
      const top = anchor.el.getBoundingClientRect().top + window.scrollY;
      window.scrollTo({top: top + frac * anchor.el.offsetHeight});
    }
  },

  /** ＋・−のボタンとメニューの「拡大」「縮小」（⌘＋・⌘−）「実際のサイズ」（⌘0）。PDF だけを拡大し、ツールバーや背景は変えない */
  zoomStep(dir) {
    if (!this.pages.length) return;
    if (dir === 'reset') this.setZoom(1, this.viewCenter());
    else if (dir === 'in') this.setZoom(ZOOMS.find((z) => z > this.zoom + 0.001) ?? this.zoom, this.viewCenter());
    else this.setZoom([...ZOOMS].reverse().find((z) => z < this.zoom - 0.001) ?? this.zoom, this.viewCenter());
  },

  /** ＋・−のボタンで拡大・縮小するときの基準：ツールバーより下に見えている範囲の真ん中 */
  viewCenter() {
    const top = this.root.querySelector('.viewer-bar').getBoundingClientRect().bottom;
    return {x: document.documentElement.clientWidth / 2, y: (top + window.innerHeight) / 2};
  },

  /** ページ幅に合わせる。合わせている間は、窓の幅が変わったら合わせ直す（fitting。自分で拡大・縮小したらやめる） */
  fitWidth() {
    this.setZoom(this.fitZoom());
    this.fitting = true;
  },
  /** 窓の幅（ページの並びの幅）が変わったとき：ページ幅に合わせている間だけ合わせ直す */
  refit() {
    if (!this.fitting || !this.pages.length) return;
    const z = this.fitZoom();
    if (Math.abs(z - this.zoom) > 0.005) {
      this.setZoom(z);
      this.fitting = true;
    }
  },

  /** at（画面の座標）を渡すと、その下にあったページの場所を描き直したあとも同じ位置に保つ（ピンチの指の下） */
  setZoom(z, at = null) {
    this.clearLasso(); // 投げ縄で選んだ囲みは、大きさが変わると合わなくなる
    this.fitting = false;
    // 指の下（ページとページの間なら、いちばん近いページ）
    const gap = (p) => {
      const r = p.el.getBoundingClientRect();
      return at.y < r.top ? r.top - at.y : at.y > r.bottom ? at.y - r.bottom : 0;
    };
    const hit = at && this.pages.length ? this.pages.reduce((a, b) => (gap(b) < gap(a) ? b : a)) : null;
    const before = hit?.el.getBoundingClientRect();
    this.zoom = clampZoom(z);
    this.layout(!hit);
    if (hit) {
      const after = hit.el.getBoundingClientRect();
      const fx = (at.x - before.left) / before.width;
      const fy = (at.y - before.top) / before.height;
      window.scrollBy(after.left + fx * after.width - at.x, after.top + fy * after.height - at.y);
    }
    this.resnapInk(); // 拡大のあと、ペンの線を描き直すまでの間も線が消えないように（inkSnap）
    this.unsnapLater();
  },

  /**
   * ペンの線の写し（v0.38.4）：ページのペンの線（SVG）を、そのページと同じ大きさのキャンバスに 1 枚の絵として描く。
   * SVG の線は、拡大率が変わるたびに WebKit が全部を描き直す。線が多いと重く、ピンチの間は見た目の拡大が止まり、
   * 指を離したあとも描き直すまで 1 秒ほど線が消えていた。キャンバスは絵なので、拡大しても描き直さない。
   * box（seenBox）を渡すと、その範囲だけを画面の細かさで描く
   */
  inkSnap(p, box = null) {
    if (!p.visible || p.snap) return;
    const paths = [...p.ink.children].filter(
      (el) => el.tagName === 'path' && el.getAttribute('d') && !el.style.clipPath && el.style.display !== 'none'
    );
    if (!paths.length) return;
    const w = p.el.clientWidth,
      h = p.el.clientHeight;
    const r = box?.r ?? Math.min(window.devicePixelRatio || 1, Math.sqrt(SNAP_PX / Math.max(1, w * h)));
    const c = document.createElement('canvas');
    c.className = 'pdf-page__snap';
    c.setAttribute('aria-hidden', 'true');
    c.width = box?.w ?? Math.max(1, Math.round(w * r));
    c.height = box?.h ?? Math.max(1, Math.round(h * r));
    if (box) this.placeBox(c, p, box);
    const ctx = c.getContext('2d');
    if (!ctx || typeof Path2D !== 'function') return;
    const [a, b, cc, d, e, f] = p.viewport.transform;
    ctx.setTransform(a * r, b * r, cc * r, d * r, e * r - (box?.x ?? 0), f * r - (box?.y ?? 0));
    for (const el of paths) {
      ctx.fillStyle = el.getAttribute('fill') || '#000';
      try {
        ctx.fill(pathOf(el));
      } catch {
        // 読めないパス：写さない
      }
    }
    p.el.querySelector('.pdf-page__layer')?.before(c);
    p.snap = c;
  },

  /** 見えているページのペンの線を写す。hide：SVG の線は隠す（ピンチの間。絵だけを動かす） */
  snapInk(hide) {
    clearTimeout(this.snapTimer);
    for (const p of this.pages) {
      this.inkSnap(p);
      if (hide && p.snap) p.ink.ownerSVGElement.style.visibility = 'hidden';
    }
  },

  /**
   * 拡大率を変えたあと：写しを今の拡大率で描き直す。前の拡大率の写しを引き伸ばしたまま残すと、
   * 捨てるまでの間（SNAP_KEEP）、くっきりした線の下に粗い線が重なって、手書きの字がにじんで見えた
   */
  resnapInk() {
    for (const p of this.pages) {
      if (!p.visible) continue;
      const box = this.boxOf(p, MAX_CANVAS_PIXELS);
      if (!box) {
        this.inkSnap(p); // 画面の外の近くのページ：今ある写しのまま（なければ作る）
        continue;
      }
      const old = p.snap;
      p.snap = null;
      this.inkSnap(p, box);
      if (old) {
        old.remove();
        old.width = old.height = 0;
      }
    }
  },

  /** ページのうち画面に見えている所（seen-box.js） */
  boxOf(p, limit) {
    const b = p.el.getBoundingClientRect();
    return seenBox(
      {left: b.left, top: b.top, width: p.el.clientWidth, height: p.el.clientHeight},
      {width: document.documentElement.clientWidth, height: window.innerHeight},
      window.devicePixelRatio || 1,
      limit
    );
  },

  /** ページの一部の絵を置く。場所は割合で決める（拡大率が変わっても、描き直すまで正しい所に重なる） */
  placeBox(c, p, box) {
    const w = p.el.clientWidth * box.r,
      h = p.el.clientHeight * box.r;
    c.style.left = `${(box.x / w) * 100}%`;
    c.style.top = `${(box.y / h) * 100}%`;
    c.style.width = `${(box.w / w) * 100}%`;
    c.style.height = `${(box.h / h) * 100}%`;
  },

  /** SVG の線を出し直す。写しは、WebKit が線を描き直すまでの間、下に残しておき、少しあとで捨てる */
  unsnapLater() {
    for (const p of this.pages) p.ink.ownerSVGElement.style.visibility = '';
    clearTimeout(this.snapTimer);
    this.snapTimer = setTimeout(() => this.dropSnaps(), SNAP_KEEP);
  },

  /** 写しを捨てる（線を書き足す・消すときは、すぐ。写しに古い線が残って見えないように） */
  dropSnaps() {
    clearTimeout(this.snapTimer);
    for (const p of this.pages) {
      if (!p.snap) continue;
      p.snap.remove();
      p.snap.width = p.snap.height = 0;
      p.snap = null;
      p.ink.ownerSVGElement.style.visibility = '';
    }
  },

  // トラックパッドの 2 本指（ピンチ）と Ctrl＋ホイールで拡大・縮小する。Chromium はピンチを ctrlKey 付きの wheel として送る。
  // 指を動かしているあいだは CSS の拡大で見た目だけを変え（PDF を毎回描き直すと重い）、止まったらその倍率で描き直す
  onWheel(e) {
    if (!e.ctrlKey || !this.pages.length || this.pinch?.touch) return;
    e.preventDefault(); // アプリ全体の拡大にしない
    if (!this.pinch) {
      const r = this.pagesEl.getBoundingClientRect();
      this.pinch = {zoom: this.zoom, x: e.clientX, y: e.clientY};
      this.pagesEl.style.transformOrigin = `${e.clientX - r.left}px ${e.clientY - r.top}px`;
      this.snapInk(true);
    }
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY; // 行単位（マウスのホイール）はおよそのピクセルに
    this.pinch.zoom = clampZoom(this.pinch.zoom * Math.exp(-dy * PINCH_SPEED));
    this.pagesEl.style.transform = `scale(${this.pinch.zoom / this.zoom})`;
    clearTimeout(this.pinchTimer);
    this.pinchTimer = setTimeout(() => this.endPinch(), PINCH_IDLE);
  },

  endPinch() {
    const p = this.pinch;
    this.pinch = null;
    if (!p || this.destroyed) return;
    if (p.frame) cancelAnimationFrame(p.frame);
    this.pagesEl.style.transform = '';
    this.pagesEl.style.transformOrigin = '';
    this.pagesEl.style.willChange = '';
    if (Math.abs(p.zoom - this.zoom) > 0.001)
      this.setZoom(p.zoom, p); // 2 本指で動かしただけなら描き直さない
    else {
      this.unsnapLater();
      for (const q of this.pages) if (q.visible && !q.rendered) this.renderPage(q); // ピンチの間に止めた絵を描き直す
      this.detailSoon();
    }
    if (p.dx || p.dy) window.scrollBy(-p.dx, -p.dy); // 指を動かした分だけ、ページも指について動く
  },

  /** ピンチを取りやめる（ペンを下ろした：2 本の指は手のひらだった）。倍率も場所も変えない */
  cancelPinch() {
    const p = this.pinch;
    this.pinch = null;
    if (!p) return;
    if (p.frame) cancelAnimationFrame(p.frame);
    this.pagesEl.style.transform = '';
    this.pagesEl.style.transformOrigin = '';
    this.pagesEl.style.willChange = '';
    this.unsnapLater();
    this.renderSoon();
    this.detailSoon();
  },

  // タッチ画面の 2 本指で拡大・縮小する（Electron はブラウザのピンチ拡大を切っているので、自分で受ける）。
  // 基準は 2 本の指の真ん中。指をそろえて動かすとスクロールにもなる（文字隠しの道具では 1 本指がなぞりになるため）
  onTouchStart(e) {
    if (e.touches.length !== 2 || !this.pages.length || (this.pinch && !this.pinch.touch) || this.drawing?.byPen)
      return;
    // ペンを近くで使っている間の 2 か所の触れは手のひら：ピンチにしない（ページが動いて線が途切れるため。v0.16.29）
    if (this.palmLikely?.() || this.palmIds?.size) {
      if (e.cancelable) e.preventDefault();
      return;
    }
    e.preventDefault(); // ブラウザのスクロールに渡さない（あとの touchmove を止められるように）
    this.cancelPointer();
    clearTimeout(this.pinchTimer);
    const [a, b] = e.touches;
    const x = (a.clientX + b.clientX) / 2,
      y = (a.clientY + b.clientY) / 2;
    const r = this.pagesEl.getBoundingClientRect();
    const zoom = this.pinch?.zoom ?? this.zoom;
    this.pinch = {
      touch: true,
      zoom,
      start: zoom,
      x,
      y,
      dx: 0,
      dy: 0,
      dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1
    };
    this.pagesEl.style.transformOrigin = `${x - r.left}px ${y - r.top}px`;
    // 描いている途中のページの絵はやめる（指を動かしている間に重い描画が割り込まない。離したら新しい倍率で描く）
    this.pauseRenders();
    // 指を動かしている間は、ページの並びを 1 枚の絵として GPU で動かす（拡大のたびに全ページを描き直さない。iPad で重かった）
    this.pagesEl.style.willChange = 'transform';
    // ペンの線（SVG）は写しの絵に替える。SVG のままだと、拡大のたびに WebKit が線を全部描き直し、見た目の拡大が止まった（v0.38.4）
    this.snapInk(true);
  },

  onTouchMove(e) {
    const p = this.pinch;
    if (!p?.touch || e.touches.length < 2) return;
    if (e.cancelable) e.preventDefault();
    const [a, b] = e.touches;
    p.zoom = clampZoom((p.start * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) / p.dist);
    p.dx = (a.clientX + b.clientX) / 2 - p.x;
    p.dy = (a.clientY + b.clientY) / 2 - p.y;
    // 見た目を変えるのは画面を描く回（1 コマ）に 1 度だけ（指の動きはそれより多く来る）
    p.frame ||= requestAnimationFrame(() => {
      p.frame = 0;
      if (this.pinch === p)
        this.pagesEl.style.transform = `translate(${p.dx}px, ${p.dy}px) scale(${p.zoom / this.zoom})`;
    });
  },

  onTouchEnd(e) {
    if (this.pinch?.touch && e.touches.length < 2) this.endPinch();
  },

  /** 1 本目の指で始めたこと（なぞり中のマーカー・動かし中の注釈・置く前の文字入れや付箋）を取りやめる。2 本目の指が来たときなど */
  cancelPointer() {
    this.tap = null;
    // 投げ縄：囲みかけはやめ、動かしかけは元へ戻す（選んだものはそのまま。v0.32.9）
    if (this.lasso) {
      this.lasso.svg.remove();
      this.lasso = null;
    }
    if (this.aiMark) {
      this.aiMark.svg.remove();
      this.aiMark = null;
    }
    this.dropLassoDrag?.();
    if (this.pan?.frame) cancelAnimationFrame(this.pan.frame);
    this.pan = null;
    const dr = this.drawing;
    if (dr?.kind === 'eraser') {
      // 消しかけたものは戻さず、1 手として残す（取り消しで戻せる）
      this.drawing = null;
      this.recordGroup(dr.steps);
    } else if (dr) {
      if (dr.el !== this.ring) dr.el.remove();
      this.liveDone?.(dr); // iPad：アプリが描いていた線も消す
      this.drawing = null;
    }
    const d = this.drag;
    if (d) {
      this.drag = null;
      d.a.el.classList.remove('is-dragging', 'is-lifted');
      d.a.el.style.left = `${d.left}px`;
      d.a.el.style.top = `${d.top}px`;
      if (d.a.kind === 'mask') this.syncCovers();
    }
  },

  /** ピンチの間：描きかけのページの絵をやめ、離すまで新しく描かない（endPinch → setZoom で描き直す） */
  pauseRenders() {
    clearTimeout(this.detailTimer);
    for (const p of this.pages) {
      p.detailTask?.cancel();
      if (p.renderTask && p.rendered && !p.drawn) {
        p.renderTask.cancel();
        p.rendered = false;
      }
    }
  },

  /**
   * 動かしている最中か（ピンチ・iPad の指のスクロールと慣性・ブラウザのスクロール）。この間に大きなページの絵を描くと、
   * 描く間と絵を GPU へ送る間だけ画面が止まり、拡大したあとのスクロールが重くなっていた
   */
  moving() {
    if (this.pinch?.touch) return true;
    if (!api.pad) return false;
    return !!(this.pan || this.glide) || performance.now() - (this.scrollAt ?? -Infinity) < RENDER_IDLE;
  },

  /** 見えていてまだ描いていないページを、動きが止まってから描く */
  renderSoon() {
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => {
      if (this.destroyed) return;
      if (this.moving()) return this.renderSoon();
      for (const q of this.pages) if (q.visible && !q.rendered) this.renderPage(q);
    }, RENDER_IDLE);
  },

  onIntersect(entries) {
    for (const e of entries) {
      const p = this.pages[Number(e.target.dataset.page) - 1];
      if (!p) continue; // 消したページ（ノートの最後のページ）
      p.visible = e.isIntersecting;
      if (p.visible && !p.rendered && this.moving()) this.renderSoon();
      else if (p.visible && !p.rendered) this.renderPage(p);
      else if (!p.visible && p.rendered) {
        // 離れたページの絵は捨てる（§9.2：見えている前後だけ描く）
        p.renderTask?.cancel();
        p.canvas.width = p.canvas.height = 0;
        p.rendered = false;
      }
      if (!p.visible) this.dropDetail(p);
    }
  },

  async renderPage(p) {
    p.renderTask?.cancel();
    p.rendered = true;
    p.drawn = false;
    const vp = p.viewport;
    const dpr = canvasScale(vp, window.devicePixelRatio || 1);
    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-page__canvas';
    canvas.setAttribute('role', 'presentation'); // 内容は文字の層が読み上げる
    // 絵の画素を、ページの要素の画素の数とぴったり同じにする（ページの大きさの端数で 1 画素でも違うと、縮めて表示されてぼける）
    canvas.width = Math.max(1, Math.round(Math.floor(vp.width) * dpr));
    canvas.height = Math.max(1, Math.round(Math.floor(vp.height) * dpr));
    const task = p.page.render({
      canvas,
      viewport: vp,
      transform: [canvas.width / vp.width, 0, 0, canvas.height / vp.height, 0, 0]
    });
    p.renderTask = task;
    try {
      await task.promise;
      if (p.renderTask !== task || this.destroyed) return;
      p.canvas.replaceWith(canvas); // 描き終わってから差し替える（ちらつかない）
      p.canvas = canvas;
      p.drawn = true;
      if (dpr < (window.devicePixelRatio || 1)) this.detailSoon();
      else this.dropDetail(p);
      this.renderTextLayer(p, vp).catch((e) => console.warn('文字の層を作れませんでした', e));
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException' && p.renderTask === task) p.rendered = false;
    }
  },

  /** 動きが止まったら、細かさの足りないページの見えている所を描き足す（スクロール・拡大のあと） */
  detailSoon() {
    clearTimeout(this.detailTimer);
    this.detailTimer = setTimeout(() => {
      if (this.destroyed) return;
      if (this.moving() || this.pinch || this.drawing) return this.detailSoon();
      for (const p of this.pages) if (p.visible && p.drawn) this.renderDetail(p);
    }, RENDER_IDLE);
  },

  /**
   * 見えている所だけを、画面の細かさで描いてページの絵に重ねる。
   * 拡大すると、ページ全体の絵は画素の上限（MAX_CANVAS_PIXELS）のために画面より粗くなり、字がにじんで見える
   * （iPad では A4 が約 150% を超えると）。上限を上げると重くなるので、見えている所だけを足す
   */
  async renderDetail(p) {
    const vp = p.viewport;
    const dpr = window.devicePixelRatio || 1;
    if (canvasScale(vp, dpr) >= dpr) return this.dropDetail(p);
    const box = this.boxOf(p, MAX_CANVAS_PIXELS);
    if (!box) return this.dropDetail(p);
    if (p.detail?.vp === vp && p.detail.box.r === box.r && covers(p.detail.box, box.seen)) return; // もう描いてある所の中で動いただけ
    p.detailTask?.cancel();
    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-page__detail';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.width = box.w;
    canvas.height = box.h;
    this.placeBox(canvas, p, box);
    const sx = (p.el.clientWidth * box.r) / vp.width,
      sy = (p.el.clientHeight * box.r) / vp.height;
    const task = p.page.render({canvas, viewport: vp, transform: [sx, 0, 0, sy, -box.x, -box.y]});
    p.detailTask = task;
    try {
      await task.promise;
      if (p.detailTask !== task) return;
      p.detailTask = null;
      if (this.destroyed || p.viewport !== vp || !p.visible) return;
      this.dropDetail(p);
      p.canvas.after(canvas);
      p.detail = {canvas, box, vp};
    } catch (e) {
      if (p.detailTask === task) p.detailTask = null;
      if (e?.name !== 'RenderingCancelledException') console.warn('見えている所を細かく描けませんでした', e);
    }
  },

  /** 細かく描いた絵を捨てる */
  dropDetail(p) {
    p.detailTask?.cancel();
    p.detailTask = null;
    if (!p.detail) return;
    p.detail.canvas.remove();
    p.detail.canvas.width = p.detail.canvas.height = 0;
    p.detail = null;
  },

  /**
   * 文字の層（pdf.js の TextLayer）：絵の上に透明な文字を同じ位置に重ねる。選択の道具のときだけマウスが届き、
   * ドラッグで選んでコピーできる。読み上げは常に文字を読める。拡大率が変わるたびに作り直す（絵と同じ）
   */
  async renderTextLayer(p, vp) {
    if (!pdfjs.TextLayer) return;
    p.textContent ??= await p.page.getTextContent();
    if (this.destroyed || p.viewport !== vp) return;
    const div = document.createElement('div');
    div.className = 'pdf-page__text';
    const layer = new pdfjs.TextLayer({textContentSource: p.textContent, container: div, viewport: vp});
    await layer.render();
    if (this.destroyed || p.viewport !== vp) return;
    p.text.replaceWith(div);
    p.text = div;
  }
};
