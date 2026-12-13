// クイズ・ホームの机（SPEC §9.10）：編集画面と同じ四隅の道具（筆箱・ポーチ・シール帳・素材。desk-tools.js）を、
// PDF のない画面でも使う。筆箱のペンで書いた線・貼ったシールや図・ちぎった紙は、画面の上の透明な「下書き」の層に置く。
// 下書きは保存しない（画面を移ると消える。クイズの計算・ちょっとした書き込み用）。
// - クイズ（#/quiz…・#/review…）：四隅のつまみを出す。ホーム（#/）：つまみは出さず、マウスを画面の端へ動かすか、
//   端からなでると出る
// - ペンを持っている間は下書きの層が指・マウスを受ける（下のボタンは押せない）。もう一度押す・Esc・「ペンを置く」で置く
// - 下書きの線と貼りものは、ページと一緒にスクロールする（文書の座標で持つ）
// - 赤シート（ポーチ・⌘R）：赤を乗算で重ねる。赤い字は消え、文字隠しペンの線は黒くなる
import {isTyping, toast} from './ui-kit.js';
import {createRedSheet} from './red-sheet.js';
import {state} from './store.js';
import {dressCase, refreshArt} from './model3d.js';
import {CSS_UNITS, DeskTools, MEMO_DEPTH, MEMO_TOOTH, cornersHtml, isModKey, tearClip} from './desk-tools.js';
import {DEFAULT_HIDER, eraserArt, heldPen, itemOf, stationeryState, toolArt, typeLabel} from '../shared/stationery.js';
import {
  createCapture,
  createDraft,
  drawMode,
  smoothOf,
  streamlineOf,
  strokePath,
  syntheticMove,
  touchesStroke
} from '../shared/ink.js';
import {growFigure, openFigureEditor, renderFigure} from './figure-view.js';
import {figureSize, growsWithSize} from '../shared/figures.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ERASER_PX = 12;
/** 下書きでの線の太さ（px）と重ね方。マーカー・文字隠しペンは太く、乗算で重ねる（下の字が読める） */
const strokeLook = (item) =>
  item.type === 'pen'
    ? {width: item.width * CSS_UNITS, blend: false}
    : {width: Math.max(10, item.width * CSS_UNITS * 2.4), blend: true};

const FUDE = `
  <aside class="fude-side is-tucked" data-v="side" data-corner="fude" aria-label="筆箱">
    <button type="button" class="fude-side__tab" data-corner-tab="fude" aria-expanded="false" title="筆箱を出す（マウスを画面の右上の端へ・右端から左へなでる）" aria-label="筆箱を出す"><span>筆箱</span></button>
    <div class="fude-side__head"><strong>筆箱</strong><span class="muted">画面に下書き（保存しません）</span></div>
    <div class="fude-side__case" data-v="slots" role="group" aria-label="筆箱のペン"></div>
    <button type="button" class="fude-side__eraser" data-desk-tool="eraser" aria-pressed="false" title="消しゴム：下書きの線をなぞって消す">
      ${eraserArt()}
      <span>消しゴム</span>
    </button>
    <div class="desk__clear"><button type="button" class="btn btn--small btn--danger btn--quiet" data-desk-clear title="下書きの線・貼ったものを全部消す">下書きを全部消す</button></div>
  </aside>`;

class Desk extends DeskTools {
  constructor() {
    const root = document.createElement('div');
    root.className = 'desk';
    root.hidden = true;
    super(root);
    // 下書きの層は大きさ 0 の目印（文書の左上）。線と貼りものは文書の座標で、そこからはみ出して描く（文書の高さを変えない）。
    // ペンを持っている間だけ、窓いっぱいの受け皿（catch）が指・マウスを受ける
    root.innerHTML = `<div class="desk-scratch" data-v="scratch"><svg class="desk-scratch__ink" aria-hidden="true"></svg></div><div class="desk-catch" data-v="catch"></div>
      ${FUDE}${cornersHtml()}
      <div class="desk-holding" data-v="holding" hidden><span data-v="holding-name"></span><button type="button" class="btn btn--small" data-desk-put title="ペンを置く（Esc）">ペンを置く</button></div>`;
    document.body.append(root);
    this.scratch = this.$('scratch');
    this.catcher = this.$('catch');
    this.inkSvg = root.querySelector('.desk-scratch__ink');
    this.strokes = []; // {el, points, width}
    this.held = null; // 持っている道具：{item, i} か 'eraser'
    this.route = null;
    this.active = false;
  }

  /** 画面が変わるたびに呼ぶ（app.js）。クイズ・ホームでだけ出す。違う画面へ移ったら下書きは消す */
  setRoute(route) {
    const mode = route === '/' ? 'home' : route.startsWith('/quiz') || route.startsWith('/review') ? 'quiz' : null;
    if (route !== this.route) this.clearScratch();
    this.route = route;
    if (!mode) return this.deactivate();
    this.root.dataset.mode = mode;
    // 机（ホーム・クイズ）の文房具は、光のない平らな 2D の絵（3D と同じ形・色。プレミアムの品だけ 3D。model3d.js の flatFor）
    if (this.root.dataset.flatArt !== '1') {
      this.root.dataset.flatArt = '1';
      refreshArt(this.root);
    }
    if (!this.active) this.activate();
  }
  activate() {
    this.active = true;
    this.root.hidden = false;
    this.st = stationeryState(state.data?.stationery);
    this.renderSlots();
    this.bindSide();
    const onClick = (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.cornerTab) return this.openCorner(t.dataset.cornerTab);
      if (t.dataset.seal || t.dataset.figure) return e.detail === 0 && this.placeStamp(this.itemSpec(t));
      if (t.dataset.sealTab) return this.renderSeal(t.dataset.sealTab);
      if (t.dataset.sozaiTab) return this.renderSozai(t.dataset.sozaiTab);
      if (this.pouchAction(t.dataset.v)) return;
      if (t.dataset.v === 'sheet') {
        this.toggleSheet();
        return this.tuckSoon();
      }
      if (t.dataset.slot !== undefined) {
        this.hold(this.held?.i === Number(t.dataset.slot) ? null : Number(t.dataset.slot));
        return this.tuckSoon();
      }
      if (t.dataset.deskTool === 'eraser') {
        this.hold(this.held === 'eraser' ? null : 'eraser');
        return this.tuckSoon();
      }
      if (t.dataset.deskClear !== undefined) return this.clearScratch();
      if (t.dataset.deskPut !== undefined) return this.hold(null);
    };
    this.on(this.root, 'click', onClick);
    this.on(this.catcher, 'pointerdown', (e) => this.onDown(e));
    this.on(document, 'keydown', (e) => {
      if (isTyping(e)) return;
      if (isModKey(e, 'r')) {
        e.preventDefault();
        this.toggleSheet();
      } else if (isModKey(e, 'd')) {
        e.preventDefault();
        this.toggleCalc();
      } else if (isModKey(e, 'k')) {
        e.preventDefault();
        this.holdHider();
      } else if (e.key === 'Escape' && (this.held || this.corner)) {
        this.hold(null);
        this.openCorner(null);
      }
    });
  }
  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.hold(null);
    this.openCorner(null);
    this.toggleSheet(false);
    this.closeTools();
    this.root.hidden = true;
  }

  // ---- 筆箱：筆箱の 6 本を並べ、押すと持つ（もう一度押すと置く） ----
  renderSlots() {
    const kase = itemOf(this.st.caseId);
    const side = this.$('side');
    side.style.setProperty('--case-base', kase.base);
    side.style.setProperty('--case-trim', kase.trim);
    this.$('slots').innerHTML = this.st.slots
      .map((id, i) => {
        const it = itemOf(id);
        if (!it)
          return `<button type="button" class="fude-side__pen is-empty" disabled aria-label="${i + 1} 本目：空き"><span class="fude-side__num">${i + 1}</span></button>`;
        const held = heldPen(it, this.st.refills?.[it.id]);
        return `<button type="button" class="fude-side__pen" data-slot="${i}" title="${it.name}（${typeLabel(it)}）" aria-pressed="false" style="--ink: ${held.color}"><span class="fude-side__num">${i + 1}</span>${toolArt(it, {label: false})}</button>`;
      })
      .join('');
    dressCase(side, this.$('slots'), kase); // 横のペンケースを、選んでいるケースの 3D の材質で描く
  }
  /** 文字隠しペン（⌘K）：筆箱の中の最初の文字隠しペン。なければ水色。持っていれば置く */
  holdHider() {
    if (this.held?.item?.type === 'hider') return this.hold(null);
    const i = this.st.slots.findIndex((id) => itemOf(id)?.type === 'hider');
    if (i >= 0) return this.hold(i);
    this.hold(null);
    this.held = {item: heldPen(itemOf(DEFAULT_HIDER)), i: -1};
    this.root.classList.add('is-holding');
    this.$('side').style.setProperty('--current', this.held.item.color);
    this.$('holding').hidden = false;
    this.$('holding-name').textContent = `${this.held.item.name}で下書きしています`;
  }
  /** 道具を持つ：i 本目のペン、'eraser'（消しゴム）、null（置く） */
  hold(what) {
    if (typeof what === 'number') {
      const it = itemOf(this.st.slots[what]);
      if (it?.type === 'lasso') return void toast('投げ縄ペンは、資料・ノートの画面で書き込みを囲んで選ぶ道具です');
      if (it?.type === 'ai') return void toast('AI ペンは、資料・ノートの画面で囲む・線を引いて AI に聞く道具です');
      this.held = it ? {item: heldPen(it, this.st.refills?.[it.id], this.st.sizes?.[it.id]), i: what} : null;
    } else this.held = what;
    for (const b of this.root.querySelectorAll('[data-slot]'))
      b.setAttribute('aria-pressed', String(this.held?.i === Number(b.dataset.slot)));
    this.root.querySelector('[data-desk-tool="eraser"]').setAttribute('aria-pressed', String(this.held === 'eraser'));
    this.root.classList.toggle('is-holding', !!this.held);
    this.$('side').style.setProperty('--current', this.held?.item?.color ?? 'transparent');
    this.$('holding').hidden = !this.held;
    this.$('holding-name').textContent =
      this.held === 'eraser' ? '消しゴムを持っています' : this.held ? `${this.held.item.name}で下書きしています` : '';
  }

  // ---- 下書き ----
  clearScratch() {
    this.figEditor?.close();
    for (const s of this.strokes) s.el.remove();
    this.strokes = [];
    for (const el of this.scratch.querySelectorAll('.desk-stamp')) el.remove();
  }
  busy() {
    return !!(this.drawing || this.carry);
  }
  onDown(e) {
    if (!this.held || e.button !== 0) return;
    e.preventDefault();
    this.catcher.setPointerCapture(e.pointerId);
    const x0 = window.scrollX,
      y0 = window.scrollY;
    const at = (ev) => {
      const [cx, cy] = this.drawing?.rule
        ? this.onRule(this.drawing, ev.clientX, ev.clientY)
        : [ev.clientX, ev.clientY];
      return [cx + x0, cy + y0];
    };
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId || syntheticMove(ev)) return; // 押していない合成の動きは線に入れない
      for (const c of ev.getCoalescedEvents?.() ?? [ev]) this.drawAt(c, at);
    };
    const up = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      this.catcher.removeEventListener('pointermove', move);
      this.catcher.removeEventListener('pointerup', up);
      this.catcher.removeEventListener('pointercancel', up);
      const d = this.drawing;
      this.drawing = null;
      if (d?.kind === 'ink') {
        cancelAnimationFrame(d.frame);
        const points = d.cap.finish(...at(ev), ev.pressure > 0 ? ev.pressure : 0.5);
        if (points.length) {
          // 書き終わり：下書きの区切りをやめ、線全体を 1 本のパスにする（書き終わりも細くなる）
          const path = document.createElementNS(SVG_NS, 'path');
          path.setAttribute('d', strokePath(points, d.width, {pressure: d.pressure, feel: d.feel}));
          d.el.replaceChildren(path);
          this.strokes.push({el: d.el, points, width: d.width});
        } else d.el.remove();
      }
    };
    if (this.held === 'eraser') this.drawing = {kind: 'eraser'};
    else {
      const look = strokeLook(this.held.item);
      // 下書き：固めた区切りのパスと、書いている先（尾）のパスを入れる箱（shared/ink.js の createDraft）
      const el = document.createElementNS(SVG_NS, 'g');
      el.setAttribute('fill', this.held.item.color);
      if (look.blend) el.classList.add('is-marker');
      const live = document.createElementNS(SVG_NS, 'path');
      el.append(live);
      this.inkSvg.append(el);
      const pressure = this.held.item.type === 'pen' ? drawMode(this.held.item, e.pointerType) : false;
      const feel = this.held.item.feel ?? null; // ペンの書き味（型番ごと）
      this.drawing = {
        kind: 'ink',
        el,
        live,
        frame: 0,
        draft: createDraft(look.width, {pressure, feel, hold: smoothOf(e.pointerType, 0.3)}),
        width: look.width,
        pressure,
        feel,
        cap: createCapture({
          minGap: 0.3,
          streamline: streamlineOf(this.held.item.feel, e.pointerType),
          smooth: smoothOf(e.pointerType, 0.3)
        }),
        rule: this.held.item.type === 'pen' ? this.rulerEdgeAt(e.clientX, e.clientY) : null
      };
    }
    this.drawAt(e, at);
    this.catcher.addEventListener('pointermove', move);
    this.catcher.addEventListener('pointerup', up);
    this.catcher.addEventListener('pointercancel', up);
  }
  drawAt(ev, at) {
    const d = this.drawing;
    if (!d) return;
    const [x, y] = at(ev);
    if (d.kind === 'eraser') {
      for (const s of [...this.strokes])
        if (touchesStroke(s.points, s.width, x, y, ERASER_PX)) {
          s.el.remove();
          this.strokes.splice(this.strokes.indexOf(s), 1);
        }
      return;
    }
    d.cap.add(x, y, d.pressure === true ? (ev.pressure > 0 ? ev.pressure : 0.5) : 0.5);
    // 描き直しは画面の描き直しごとに 1 回（細かく来る点のたびには描かない）。先は今の位置までのばす
    if (d.frame) return;
    d.frame = requestAnimationFrame(() => {
      d.frame = 0;
      if (this.drawing !== d) return;
      const {frozen, live} = d.draft.update(d.cap.points);
      for (const f of frozen) {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', f);
        d.el.insertBefore(path, d.live);
      }
      d.live.setAttribute('d', live);
    });
  }

  // ---- 貼りもの（下書きの層に置く。ドラッグで動かし、× で外す） ----
  placeStamp(spec) {
    return this.putStamp(spec, window.innerWidth / 2, window.innerHeight / 2);
  }
  dropStamp(spec, px, py, cx, cy) {
    this.putStamp(spec, cx, cy);
    return true;
  }
  /** 画面の点（cx, cy）を真ん中にして貼る。戻りは {el} */
  putStamp(spec, cx, cy) {
    const w = spec.w * CSS_UNITS,
      h = spec.h * CSS_UNITS;
    const el = document.createElement('div');
    el.className = `desk-stamp desk-stamp--${spec.type}`;
    Object.assign(el.style, {
      left: `${cx - w / 2 + window.scrollX}px`,
      top: `${cy - h / 2 + window.scrollY}px`,
      width: `${w}px`,
      height: `${h}px`
    });
    if (spec.type === 'memo') {
      el.style.setProperty('--memo', spec.color);
      el.innerHTML = '<div class="desk-stamp__memo"></div>';
      el.firstElementChild.textContent = spec.body;
      el.firstElementChild.style.clipPath = tearClip(w, MEMO_DEPTH * CSS_UNITS, MEMO_TOOTH * CSS_UNITS);
    } else if (spec.type === 'figure') {
      // 図：押すと書き換え（決め事・文字）。右クリックでも（座標平面は描く式を選ぶ）
      const fig = document.createElement('div');
      el.append(fig);
      el.figStyle = {type: 'figure', ref: spec.ref, ...(spec.params ? {params: spec.params} : {})};
      renderFigure(fig, el.figStyle);
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.editFigure(el, 'formula');
      });
    } else {
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      this.stickerSrc(spec.ref).then((url) => (img.src = url));
      el.append(img);
    }
    el.insertAdjacentHTML(
      'beforeend',
      '<button type="button" class="desk-stamp__remove" aria-label="外す" title="外す"><span class="ico ico--close" aria-hidden="true"></span></button><span class="desk-stamp__grip" title="ドラッグで大きさを変える" aria-hidden="true"></span>'
    );
    el.querySelector('.desk-stamp__remove').addEventListener('click', () => {
      this.figEditor?.close();
      el.remove();
    });
    // ドラッグで動かす。右下のつまみで大きさを変える（ちぎった紙のほかは縦横の比を保つ）。動かさずに離したら、図は書き換え
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button') || el.querySelector('.fig.is-editing')) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const resize = !!e.target.closest('.desk-stamp__grip');
      const x0 = e.clientX,
        y0 = e.clientY;
      const l0 = parseFloat(el.style.left),
        t0 = parseFloat(el.style.top),
        w0 = el.offsetWidth,
        h0 = el.offsetHeight;
      const style0 = el.figStyle;
      let moved = false;
      const move = (ev) => {
        const dx = ev.clientX - x0,
          dy = ev.clientY - y0;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        moved = true;
        if (resize && el.figStyle && growsWithSize(el.figStyle.ref)) {
          // 表・数直線・座標平面：伸ばした向きのます・目盛りが増える（1 ますの大きさは変えない）
          const unit = w0 / figureSize(style0.ref, style0.params).w;
          const g = growFigure(style0, unit, Math.max(24, w0 + dx), Math.max(24, h0 + dy));
          el.figStyle = g.style;
          el.style.width = `${g.w}px`;
          el.style.height = `${g.h}px`;
          renderFigure(el.querySelector('.fig'), g.style);
          this.showGrowTip(el, g.style);
        } else if (resize) {
          const w = Math.max(24, w0 + dx);
          el.style.width = `${w}px`;
          el.style.height = `${spec.type === 'memo' ? Math.max(24, h0 + dy) : (w * h0) / w0}px`;
        } else {
          el.style.left = `${l0 + dx}px`;
          el.style.top = `${t0 + dy}px`;
        }
      };
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        this.showGrowTip(null);
        if (!moved && !resize && el.figStyle) this.editFigure(el, e.target.closest('[data-curve]') ? 'formula' : null);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
    });
    this.scratch.append(el);
    return {el};
  }

  /** 下書きの図を書き換える（保存はしない） */
  editFigure(el, focus = null) {
    this.figEditor?.close();
    this.figEditor = openFigureEditor({
      host: this.root,
      el: el.querySelector('.fig'),
      style: el.figStyle,
      focus,
      onChange: (st) => (el.figStyle = st),
      // ます・目盛りの数を変えたら、貼った大きさも同じ割合で
      onResize: (kx, ky) => {
        el.style.width = `${el.offsetWidth * kx}px`;
        el.style.height = `${el.offsetHeight * ky}px`;
      },
      onClose: (st) => {
        el.figStyle = st;
        this.figEditor = null;
      }
    });
  }

  // ---- 赤シート：画面の上に赤を乗算で重ねる。ドラッグで動かし、四隅とふちのつまみで大きさを変える（red-sheet.js） ----
  toggleSheet(on = !this.sheet) {
    if (!on) {
      this.sheet?.remove();
      this.sheet = null;
    } else if (!this.sheet) {
      const el = createRedSheet({
        left: Math.round(window.innerWidth * 0.2),
        top: Math.round(window.innerHeight * 0.45),
        width: Math.round(window.innerWidth * 0.6),
        height: 200
      });
      this.root.append(el);
      this.sheet = el;
    }
    this.$('sheet').setAttribute('aria-pressed', String(!!this.sheet));
  }
}

let desk = null;
/** 画面が変わったら呼ぶ（app.js の render）。クイズ・ホームで机を出し、ほかの画面ではしまう */
export function deskRoute(route) {
  if (!desk) {
    if (route !== '/' && !route.startsWith('/quiz') && !route.startsWith('/review')) return;
    desk = new Desk();
  }
  desk.setRoute(route);
}
