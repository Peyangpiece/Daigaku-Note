// PDF の編集画面：ペンの線・マーカー・消しゴム。Viewer のメソッド（viewer.js が prototype に足す。this は Viewer）
import {snapRange} from '../../../shared/text-snap.js';
import {recognize} from '../../../shared/shape.js';
import {
  boundsOf,
  createCapture,
  createDraft,
  drawMode,
  feelStyle,
  liveFeel,
  smoothOf,
  streamlineOf,
  encodePoints,
  modeStyle,
  speedPressure,
  strokeOptions,
  strokePath,
  syntheticMove,
  touchesStroke
} from '../../../shared/ink.js';
import {lineOf, ERASER_PX, SVG_NS} from './shared.js';
import {createLiveCanvas} from './live-canvas.js';

/** 書き終わりでペン先をこの時間止めると、図形に直す（ms。Apple のメモと同じくらい） */
const HOLD_MS = 600;
/** これより動いたら「止めた」とみなさない（画面の px。ペン先の小さなふるえは数えない） */
const HOLD_PX = 4;
/** 図形に直したあと、ここまで動いたら直すのをやめて、ふつうの線に戻す（画面の px。書いている途中で止めただけのとき。v0.32.8） */
const RESUME_PX = 10;
/** これより小さい線（縦横の長いほうが画面でこの px 未満）は図形に直さない：字を書き終えて止めただけで形にならない（v0.32.8） */
const SHAPE_MIN_PX = 40;
/**
 * 書いている途中の線をすぐ出す（v0.38.0。iPad のアプリだけ。ipad/ios/App/App/LiveInk.swift）。ページで描くと、ペンの動きが届くまでと
 * 画面に出るまでに何コマかかかって線が遅れて見えるので、書いている途中の線はアプリが画面の上に直接描く。残す線はこれまでどおりここで作る
 */
const liveInk = () => {
  const cap = globalThis.Capacitor;
  return cap?.isNativePlatform?.() ? (cap.Plugins?.LiveInk ?? null) : null; // 古いアプリでは呼んでも失敗するだけ（ここで描く）
};
/**
 * アプリが知らせる、ペンが触れた・離れた（v0.38.3）。iPad の画面（WebKit）は、すぐ離した触れ（点を打つ）の「離した」を
 * 渡さないことがあり、そのまま次の画の動きが同じ線に足されて、点と次の画が線でつながった。アプリはペンそのものを見ているので、
 * 書いている途中に新しい触れが始まったら、そこで線を分ける。at：触れた時刻、ended：離した時刻、claimed：その触れの線がある
 */
const pen = {at: 0, ended: 0, claimed: true, watching: false, viewer: null};
const watchPen = (live, viewer) => {
  pen.viewer = viewer;
  if (pen.watching) return;
  pen.watching = true;
  try {
    live
      .addListener?.('began', () => {
        pen.at = performance.now();
        pen.ended = 0;
        pen.claimed = false;
        const d = pen.viewer?.drawing;
        if (d?.kind !== 'ink' || !d.byPen) return;
        // 書き始めてすぐ：この線の触れ（ページへの動きのほうが先に届いた）。そうでなければ、離したのを受け取りそこねた
        if (!d.touchAt && pen.at - d.startedAt < 150) {
          d.touchAt = pen.at;
          pen.claimed = true;
        } else d.retouch = true;
      })
      ?.catch?.(() => {});
    live
      .addListener?.('ended', () => {
        pen.ended = performance.now();
        setTimeout(() => pen.viewer?.penLifted?.(), 250);
      })
      ?.catch?.(() => {});
  } catch {
    // 古いアプリ：知らせはない
  }
};
/** スクリブル（手書きを文字にする iPadOS の機能）を、ペンで書く道具のときは外す（LiveInk.swift の setScribble） */
let scribbleOn = null;
const byPenNow = (e) => e.pointerType === 'pen';
/** パソコン（Surface など）：窓に重ねた低遅延のキャンバス（live-canvas.js）。窓ごとに 1 つ */
let liveCanvas = null;
const canvasInk = () => (liveCanvas ??= createLiveCanvas());

/** 図形に直すかどうか（筆箱の「図形に直す」。ふだんは直す） */
const SHAPE_KEY = 'viewer.shapeSnap';
const shapeSnapOn = () => {
  try {
    return localStorage.getItem(SHAPE_KEY) !== '0';
  } catch {
    return true;
  }
};

export const methods = {
  // ---- ペン・マーカー・消しゴム（§9.8）----
  // resume：離したのを受け取りそこねたあとの、次の触れの動き（e は pointermove。ペンを捕まえているので、要素は位置から探す）
  startDraw(e, penEraser = false, resume = false) {
    if (e.button !== 0 && !penEraser && !resume) return;
    const target = resume ? document.elementFromPoint(e.clientX, e.clientY) : e.target;
    if (!target || target.closest('.anno-note__pop')) return;
    const pageEl = target.closest('.pdf-page');
    if (!pageEl) return;
    this.dropSnaps?.(); // 拡大のあとのペンの線の写し（pages.js の inkSnap）は捨てる。書き足す・消す線と食い違わないように
    // 前の線がまだ終わっていない（離したのが届かなかった）：そこまでで残す
    if (this.drawing?.kind === 'ink' && e.pointerType !== 'touch') this.finishInk({type: 'pointercancel'});
    // ペンを使ったあとの指：書かずに、1 本指でスクロールする（手のひらが当たっても線にならない）
    if (e.pointerType === 'touch' && this.penSeen) {
      if (!this.drawing) this.pan = {pointer: e.pointerId, x: e.clientX, y: e.clientY};
      return;
    }
    e.preventDefault();
    this.finishEdit();
    this.select(null);
    this.openCase(false);
    const p = this.pages[Number(pageEl.dataset.page) - 1];
    const tool = penEraser ? 'eraser' : this.tool;
    try {
      this.pagesEl.setPointerCapture(e.pointerId); // ページの外へはみ出しても、離すまで受け取る
    } catch {
      // 指がもう離れていた（押してすぐ離した）など。受け取れる間だけ書く
    }
    const byPen = e.pointerType === 'pen';
    if (tool === 'eraser') {
      this.clearLasso?.(); // 消すと、投げ縄で選んでいたものが消えても囲みが残るので、選ぶのをやめる（v0.32.9）
      this.drawing = {kind: 'eraser', p, pointer: e.pointerId, byPen, steps: [], el: this.eraserRing()};
      return this.eraseAt(e);
    }
    if (tool === 'line') {
      this.startLine(e, p, pageEl.getBoundingClientRect());
      this.drawing.byPen = byPen;
      return;
    }
    const box = pageEl.getBoundingClientRect();
    const pressure = drawMode(this.penItem, e.pointerType); // 筆圧を使わないペンは 'even'
    const vp = p.viewport;
    // 下書き：固めた区切りのパスと、書いている先（尾）のパスを入れる箱（shared/ink.js の createDraft。v0.16.27）
    const el = document.createElementNS(SVG_NS, 'g');
    el.setAttribute('fill', this.penItem.color);
    el.classList.add('ink-draft');
    const live = document.createElementNS(SVG_NS, 'path');
    el.append(live);
    p.ink.append(el);
    // 間引き：画面で 0.3px より近い点は捨てる。なめらかさ：ペンは控えめ（遅れを小さく）、指・マウスは強め（手ぶれを抑える）
    // 手ぶれ補正はペンの書き味（型番ごと）。指・マウスは少し強め
    const gap = 0.3 / vp.scale;
    const cap = createCapture({
      minGap: gap,
      streamline: streamlineOf(this.penItem.feel, e.pointerType),
      smooth: smoothOf(e.pointerType, gap)
    });
    // ペン先で筆圧を使う線は、書き終わりを細くしない（離したときに形が変わらないように。liveFeel。v0.38.2）
    const feel = e.pointerType === 'pen' && pressure === true ? liveFeel(this.penItem.feel) : this.penItem.feel;
    const d = (this.drawing = {
      kind: 'ink',
      p,
      el,
      live,
      draft: createDraft(this.penItem.width, {pressure, feel, hold: smoothOf(e.pointerType, gap)}),
      hold: smoothOf(e.pointerType, gap),
      feel,
      cap,
      box,
      pressure,
      byPen: e.pointerType === 'pen',
      pointer: e.pointerId,
      item: this.penItem,
      sim: 0.5,
      last: null,
      rule: this.rulerEdgeAt(e.clientX, e.clientY) // 定規のふちのすぐ外から書き始めたら、ふちに沿わせる
    });
    d.startedAt = performance.now();
    if (byPenNow(e) && !pen.claimed && d.startedAt - pen.at < 150) {
      d.touchAt = pen.at; // アプリの「触れた」が先に届いた
      pen.claimed = true;
    }
    this.addInkPoint(d, e);
    this.drawInk();
    this.liveStart(d, e, resume);
  },

  /**
   * 書いている途中に、アプリが新しい触れを知らせていた（離したのが届かなかった）：その触れの最初の動き（前の点から時間が
   * あいた・離れた所）で線を分ける。分けたら true
   */
  penRetouched(d, e) {
    if (!d.retouch) return false;
    const ev = e.getCoalescedEvents?.()?.[0] ?? e;
    const l = d.lastEv;
    if (l && ev.timeStamp - l.t < 40 && Math.hypot(ev.clientX - l.x, ev.clientY - l.y) < 8) return false;
    this.finishInk({type: 'pointercancel'});
    this.startDraw(e, false, true);
    if (this.drawing) {
      this.drawing.touchAt = pen.at;
      pen.claimed = true;
    }
    return true;
  },

  /** アプリがペンを離したと知らせてから少し待っても、線が終わっていない（離したのが届かなかった）：そこまでで残す */
  penLifted() {
    const d = this.drawing;
    if (this.destroyed || d?.kind !== 'ink' || !d.byPen || !pen.ended || pen.at > pen.ended) return;
    if ((d.movedAt ?? 0) > pen.ended) return; // 離したあとにも動きが来ている（まだ届く途中）
    this.liftMissed = {pointer: d.pointer, at: pen.ended};
    this.finishInk({type: 'pointercancel'});
  },

  /** 離したのが届かなかった線のあとで、次の触れの動きだけが来た（触れたのが届かない）：その動きから書き始める */
  penResume(e) {
    const m = this.liftMissed;
    if (!m || this.drawing || m.pointer !== e.pointerId || e.pointerType !== 'pen') return false;
    if (!(pen.at > m.at && pen.at > pen.ended)) return false; // アプリが新しい触れを知らせていない
    this.liftMissed = null;
    if (this.tool !== 'ink') return false;
    this.startDraw(e, false, true);
    if (this.drawing) {
      this.drawing.touchAt = pen.at;
      pen.claimed = true;
    }
    return !!this.drawing;
  },

  /** 持った道具に合わせて、アプリのスクリブルを外す・戻す。アプリの知らせも受け始める */
  penScribble(tool) {
    const live = liveInk();
    if (!live) return;
    watchPen(live, this);
    const on = !['ink', 'line', 'eraser', 'mask', 'lasso', 'ai'].includes(tool);
    if (on === scribbleOn) return;
    scribbleOn = on;
    live.scribble?.({on})?.catch?.(() => {});
  },

  /**
   * ペンで書き始めた線の、書いている途中をすぐ出す。iPad のアプリはアプリに描いてもらい（LiveInk.swift）、
   * パソコンは低遅延のキャンバスに描く（live-canvas.js）。定規に沿わせる線は、ここで位置を直すので頼まない
   */
  liveStart(d, e, resume = false) {
    if (e.pointerType !== 'pen' || d.rule) return;
    const width = d.item.width * d.p.viewport.scale; // 画面の px
    // ページの線と同じ太さの変わり方（筆圧・書き始めの細り・当たりの向き・手ごたえ）で描いてもらう。離したときに形が変わらないように
    const o = d.pressure === true ? strokeOptions(width, {pressure: true, feel: d.feel}) : null;
    const opts = {
      color: d.item.color,
      width,
      thinning: o?.thinning ?? 0,
      taper: o?.taperStart ?? 0,
      sweet: o?.sweet ?? 0,
      grain: o?.grain ?? 0,
      even: !o
    };
    const hide = () => {
      // 途中の線を別に描いている間は、ここの下書きは描かない（重ねても見えないので、手間を省く）
      d.nativeShown = true;
      d.el.style.visibility = 'hidden';
    };
    const live = liveInk();
    if (live) {
      d.native = 'app';
      // ここの下書きも描き続ける（隠さない）：アプリの線が同じ色で上に重なる。アプリが描けなかったときにも線が消えない
      // （v0.38.1。0.38.0 は隠していたので、アプリの板が出ていないと離すまで線が出なかった）
      // 続きから書き始めた（resume）ときは、アプリの触れの始まりと位置が合わないので、位置で確かめない
      live.confirm(resume ? opts : {...opts, x: e.clientX, y: e.clientY}).catch(() => {});
      return;
    }
    if (globalThis.Capacitor?.isNativePlatform?.()) return;
    let s = null;
    try {
      s = canvasInk().begin(e, opts);
    } catch {
      s = null; // 描けない環境：ここで描く
    }
    if (!s) return;
    d.native = 'canvas';
    d.liveStroke = s;
    hide();
  },

  /** 途中の線を消す（ここで描いた線と入れ替える）。later：ここの線が画面に出てから */
  liveDone(d, later = false) {
    if (!d?.native) return;
    const kind = d.native,
      s = d.liveStroke;
    d.native = false;
    d.nativeShown = false;
    d.liveStroke = null;
    const go = () =>
      kind === 'app'
        ? liveInk()
            ?.done()
            .catch(() => {})
        : liveCanvas?.done(s);
    if (later) requestAnimationFrame(() => requestAnimationFrame(go));
    else go();
  },

  /**
   * ペン先を止めたかを見張る（書いている間の動きのたびに）。止めたまま HOLD_MS たったら、書いた線を図形に直す（snapShape）。
   * 定規に沿わせて書いている線は直さない
   */
  watchHold(d, e) {
    if (d.shape || d.rule || !this.shapeSnap) return;
    const h = d.hold;
    if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) < HOLD_PX) return;
    clearTimeout(h?.timer);
    d.hold = {x: e.clientX, y: e.clientY, timer: setTimeout(() => this.snapShape(d), HOLD_MS)};
  },

  /** 書いた線を図形（直線・矢印・円・四角形など。shared/shape.js）に直して見せる。離すとその形で残る */
  snapShape(d) {
    if (this.drawing !== d || d.shape) return;
    const pts = d.cap.points;
    if (pts.length < 2) return;
    // 小さな線（字の大きさ）は直さない
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const [x, y] of pts) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (Math.max(x1 - x0, y1 - y0) * d.p.viewport.scale < SHAPE_MIN_PX) return;
    const shape = recognize(pts, {yUp: true});
    if (!shape) return;
    d.shape = shape;
    d.shapeAt = {x: d.hold.x, y: d.hold.y};
    // アプリが描いていた線は消し、ここで図形を見せる（このあとは、ここで描く）
    this.liveDone(d);
    d.el.style.visibility = '';
    cancelAnimationFrame(this.inkFrame);
    this.inkFrame = 0;
    d.el.replaceChildren();
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute(
      'd',
      strokePath(
        shape.points.map(([x, y]) => [x, y, 0.5]),
        d.item.width,
        {pressure: 'even'}
      )
    );
    d.el.append(path);
  },

  /** 図形に直したあとで、また動かした：直すのをやめ、書いた線をそのまま見せて続ける（途中で止めただけ。線は捨てない） */
  unsnapShape(d) {
    d.shape = null;
    d.shapeAt = null;
    d.hold = null;
    d.el.replaceChildren(d.live);
    d.draft = createDraft(d.item.width, {pressure: d.pressure, feel: d.feel, hold: d.hold});
    this.drawInk();
  },

  /** 図形に直すか（このパソコン・iPad の中だけ覚える）を読み、筆箱のボタンに出す */
  initShapeSnap() {
    this.shapeSnap = shapeSnapOn();
    this.$('shape-snap')?.setAttribute('aria-pressed', String(this.shapeSnap));
  },

  /** 筆箱の「図形に直す」を切り替える */
  setShapeSnap(on) {
    this.shapeSnap = !!on;
    try {
      localStorage.setItem(SHAPE_KEY, on ? '1' : '0');
    } catch {
      // 覚えられなくても使える
    }
    this.$('shape-snap')?.setAttribute('aria-pressed', String(this.shapeSnap));
  },

  /** 画面の点 → PDF の点と筆圧。筆圧の取れない道具では動く速さから作る */
  inkPoint(d, ev) {
    const [cx, cy] = this.onRule(d, ev.clientX, ev.clientY);
    const [x, y] = d.p.viewport.convertToPdfPoint(cx - d.box.left, cy - d.box.top);
    let pr;
    if (d.pressure === 'even') pr = 0.5;
    else if (d.pressure) pr = ev.pressure > 0 ? ev.pressure : 0.5;
    else {
      const t = ev.timeStamp;
      if (d.last) {
        const dt = Math.max(1, t - d.last.t);
        d.sim = speedPressure(d.sim, Math.hypot(x - d.last.x, y - d.last.y) / dt);
      }
      d.last = {x, y, t};
      pr = d.sim;
    }
    return [x, y, pr];
  },

  addInkPoint(d, e) {
    // 押していない動き（buttons が 0）は線に入れない：ページの並びが変わった・スクロールしたあとに、ブラウザが押していない
    // 合成の動きを送ることがあり（位置がずれていることもある）、書いていない線が出る（v0.16.28）
    if (syntheticMove(e)) return;
    if (d.shape) {
      // 図形に直したあとは、止めたままなら線を足さない。大きく動かしたら直すのをやめ、ふつうに書き続ける
      if (Math.hypot(e.clientX - d.shapeAt.x, e.clientY - d.shapeAt.y) < RESUME_PX) return;
      this.unsnapShape(d);
    }
    this.watchHold(d, e);
    // ページの画面の位置は、書いている間にスクロールしたときだけ取り直す（線が離れた所へ飛ばない。毎回測ると描き直しのたびに
    // 配置の計算をやり直させて重いので、スクロールの位置が変わったときだけ。v0.16.29）
    if (d.sx !== window.scrollX || d.sy !== window.scrollY) {
      d.sx = window.scrollX;
      d.sy = window.scrollY;
      d.box = d.p.el.getBoundingClientRect();
    }
    // 間の点（画面の描き直しより細かく来る点）もすべて使う。線がかくかくしない
    const evs = e.getCoalescedEvents?.() ?? [];
    const list = evs.length ? evs : [e];
    const lastEv = list[list.length - 1];
    d.lastEv = {x: lastEv.clientX, y: lastEv.clientY, t: lastEv.timeStamp};
    d.movedAt = performance.now();
    for (const ev of list) {
      const [x, y, pr] = this.inkPoint(d, ev);
      if (!d.cap.add(x, y, pr) && d.cap.points.length >= 5000) return this.finishInk(e);
    }
    // 予測の点（getPredictedEvents）や今の位置までの直線は足さない：急な曲がり・止めで、書いていない線が一瞬見えるため（v0.16.28）
  },

  drawInk() {
    if (this.inkFrame) return;
    this.inkFrame = requestAnimationFrame(() => {
      this.inkFrame = 0;
      const d = this.drawing;
      if (d?.kind !== 'ink' || d.shape || d.nativeShown) return;
      // 固めた区切りは足すだけで、描き直すのは尾だけ（長い線でも重くならない）。描くのは書いた点だけ
      const {frozen, live} = d.draft.update(d.cap.points);
      for (const f of frozen) {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', f);
        d.el.insertBefore(path, d.live);
      }
      d.live.setAttribute('d', live);
    });
  },

  finishInk(e) {
    const d = this.drawing;
    this.drawing = null;
    cancelAnimationFrame(this.inkFrame);
    this.inkFrame = 0;
    d.el.remove();
    d.box = d.p.el.getBoundingClientRect();
    clearTimeout(d.hold?.timer);
    // 図形に直した線は、その形で、どこも同じ太さ（筆圧なし）で残す
    const pressure = d.shape ? 'even' : d.pressure;
    // 途中で取り消された（pointercancel：OS・ブラウザが操作を引き取った）ときは、そこまで書いた線を残す（最後の点は足さない）
    const points = d.shape
      ? d.shape.points.map(([x, y]) => [x, y, 0.5])
      : e?.type === 'pointercancel'
        ? d.cap.points
        : d.cap.finish(...this.inkPoint(d, e));
    if (!points.length) return void this.liveDone(d);
    const style = {
      color: d.item.color,
      width: d.item.width,
      ...modeStyle(pressure),
      ...feelStyle(d.feel, pressure)
    };
    const a = this.addAnno({
      key: `k${this.seq++}`,
      id: null,
      page: d.p.num,
      kind: 'ink',
      rect: boundsOf(points, d.item.width),
      body: encodePoints(points),
      style
    });
    this.record(a.key, null, this.snap(a));
    this.scheduleSave(a, 0);
    this.liveDone(d, true); // ここの線が画面に出てから、アプリの線を消す（線が一瞬消えないように）
    this.autoNotePage?.(a); // ノートの最後のページの下のほうに書いたら、次のページを足す（viewer/notebook.js）
    return a;
  },

  // マーカー（アンダーライン）：なぞった横の範囲に、文字の行の下へまっすぐな線を引く。文字のない所では、なぞった高さに引く
  startLine(e, p, box) {
    p.textPromise ??= this.textItems(p);
    const el = document.createElement('div');
    el.className = 'anno-line anno-line--draft';
    el.style.setProperty('--line', this.penItem.color);
    p.layer.append(el);
    const x = e.clientX - box.left,
      y = e.clientY - box.top;
    const d = (this.drawing = {
      kind: 'line',
      p,
      el,
      box,
      item: this.penItem,
      x0: x,
      y0: y,
      x1: x,
      y1: y,
      pointer: e.pointerId,
      line: null
    });
    p.textPromise
      .then((raw) => {
        const onLine = this.screenItems(p, raw).filter((it) => y >= it.hitTop && y <= it.hitBottom);
        if (!onLine.length || this.drawing !== d) return;
        d.line = lineOf(onLine);
        this.drawLineDraft();
      })
      .catch(() => {});
    this.drawLineDraft();
  },

  /** マーカーの線の箱（ページの中の px）。文字の行の上なら字の下端に、そうでなければなぞり始めの高さに */
  lineBox(d, x1 = Math.min(d.x0, d.x1), x2 = Math.max(d.x0, d.x1)) {
    const h = Math.max(2, d.item.width * d.p.viewport.scale);
    const mid = d.line ? d.line.bottom : d.y0;
    return {left: x1, top: mid - h / 2, width: x2 - x1, height: h};
  },

  drawLineDraft() {
    const d = this.drawing;
    const b = this.lineBox(d);
    Object.assign(d.el.style, {left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px`});
  },

  async finishLine() {
    const d = this.drawing;
    this.drawing = null;
    d.el.remove();
    let x1 = Math.min(d.x0, d.x1),
      x2 = Math.max(d.x0, d.x1);
    if (x2 - x1 < 3) return;
    const raw = await d.p.textPromise.catch(() => []);
    if (this.destroyed) return;
    // 文字の行の上なら、端を字の切れ目に合わせる（字の途中で切らない）
    const onLine = this.screenItems(d.p, raw).filter((it) => d.y0 >= it.hitTop && d.y0 <= it.hitBottom);
    if (onLine.length) {
      d.line = lineOf(onLine);
      const hit = onLine.filter((it) => it.left < x2 && it.right > x1);
      const snapped = hit.length && snapRange(hit, x1, x2, this.measureChar);
      if (snapped) {
        x1 = snapped.left;
        x2 = snapped.right;
      }
    }
    const a = this.addAnno({
      key: `k${this.seq++}`,
      id: null,
      page: d.p.num,
      kind: 'line',
      rect: this.fromScreen(d.p.num, this.lineBox(d, x1, x2)),
      body: '',
      style: {color: d.item.color, width: d.item.width}
    });
    this.record(a.key, null, this.snap(a));
    this.scheduleSave(a, 0);
  },

  // 消しゴム：なぞったところに触れたペンの線・マーカー・文字隠しを消す。ひとなぞりで消したものは 1 手で取り消せる
  eraserRing() {
    this.ring ??= Object.assign(document.createElement('div'), {className: 'eraser-ring'});
    this.ring.style.setProperty('--r', `${ERASER_PX}px`);
    if (!this.ring.isConnected) this.root.append(this.ring);
    return this.ring;
  },

  moveRing(e) {
    const ring = this.eraserRing();
    ring.style.left = `${e.clientX}px`;
    ring.style.top = `${e.clientY}px`;
  },

  eraseAt(e) {
    const d = this.drawing;
    this.moveRing(e);
    const p = d.p;
    const box = p.el.getBoundingClientRect();
    const evs = e.getCoalescedEvents?.() ?? [];
    for (const ev of evs.length ? evs : [e]) {
      const sx = ev.clientX - box.left,
        sy = ev.clientY - box.top;
      const [x, y] = p.viewport.convertToPdfPoint(sx, sy);
      const r = ERASER_PX / p.viewport.scale;
      for (const a of [...this.annos.values()]) {
        if (a.page !== p.num || a.removed) continue;
        let hit = false;
        if (a.kind === 'ink') {
          const b = a.rect;
          hit =
            x >= b.x - r &&
            x <= b.x + b.w + r &&
            y >= b.y - r &&
            y <= b.y + b.h + r &&
            touchesStroke(a.points, a.style.width, x, y, r);
        } else if (a.kind === 'line' || a.kind === 'mask') {
          const s = this.toScreen(a.page, a.rect);
          const nx = Math.max(s.left, Math.min(sx, s.left + s.width)),
            ny = Math.max(s.top, Math.min(sy, s.top + s.height));
          hit = Math.hypot(sx - nx, sy - ny) <= ERASER_PX;
        }
        if (!hit) continue;
        d.steps.push({key: a.key, before: this.snap(a), after: null});
        this.removeAnno(a, false);
      }
    }
  }
};
