// 書いている途中の線をすぐ出す（パソコン。Surface などのペン。v0.38.0）。iPad のアプリでは ipad/ios/App/App/LiveInk.swift が同じことをする。
// ページの SVG で描くと、動きが来てから次の描き直し（requestAnimationFrame）を待ち、さらに画面の合成を待つので、線がペン先から遅れて見える。
// そこで、書いている途中の線だけを、窓に重ねた透明なキャンバスに描く：
// - 低遅延のキャンバス（desynchronized）：描いたものを、画面の合成を待たずに出す
// - pointerrawupdate：描き直しの区切りを待たずに届く動き（使えれば。なければ pointermove）。間の点（getCoalescedEvents）も使う
// - 予測の点（getPredictedEvents）を別のキャンバスに描き、次の動きで消す
// - Windows の「ペン先までの線」（navigator.ink。Delegated Ink Trails）：最後に描いた点からいまのペン先までを、OS が画面に直接描く
// 線を残す・形を決めるのは、これまでどおり ink.js。ここは見せるだけ
const DPR_MAX = 3;

const ease = (t) => 1 - (1 - t) * (1 - t);
const texture = (t) => (Math.sin(t * 1.7) + Math.sin(t * 4.3 + 1.3) * 0.6) / 1.6;
/**
 * i 番目の点の線の太さ（直径）：ページの線（shared/ink.js の strokeOutline）と同じ式（v0.38.2。0.38.1 までは筆圧だけで、
 * 書き始めの細り・当たりの向き・手ごたえがなく、離してページの線と入れ替わると形が変わって見えた）。
 * 当たりの向き（sweet）は前後 2 点の向きで決めるが、書いている先はまだ後の点がないので、ある点だけで決める
 */
export function liveWidth(s, i) {
  if (s.even) return s.width;
  const pt = s.points[i];
  const along = s.along[i] ?? 0;
  let d = s.width * Math.max(0.45, 1 + s.thinning * (pt[2] - 0.5) * 2);
  if (s.taper > 0) d *= 0.35 + 0.65 * ease(Math.min(1, along / s.taper));
  if (s.sweet > 0) {
    const a = s.points[Math.max(0, i - 2)],
      b = s.points[Math.min(s.points.length - 1, i + 2)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    d *= 1 - s.sweet * (1 - (len ? Math.abs(b[1] - a[1]) / len : 1));
  }
  if (s.grain > 0) d *= 1 + s.grain * texture(along / s.width);
  return s.sweet > 0 || s.grain > 0 ? Math.max(s.width * 0.16, d) : d;
}
/** 点を足す（線の始まりからの長さも覚える） */
const push = (s, pt) => {
  const last = s.points[s.points.length - 1];
  s.along.push(last ? s.along[s.along.length - 1] + Math.hypot(pt[0] - last[0], pt[1] - last[1]) : 0);
  s.points.push(pt);
};
const pressureOf = (e) => (e.pressure > 0 ? e.pressure : 0.5);

export function createLiveCanvas({doc = document, win = window} = {}) {
  let base = null, // 描いた線
    ahead = null, // 予測の点（動きのたびに描き直す）
    bctx = null,
    actx = null,
    dpr = 1,
    presenter = null,
    presenterAsked = false,
    aheadBox = null;
  const strokes = []; // 見せている線（done で前から消す）
  let active = null;

  const make = () => {
    const c = doc.createElement('canvas');
    c.className = 'live-ink';
    c.setAttribute('aria-hidden', 'true');
    Object.assign(c.style, {position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483000'});
    doc.body.append(c);
    return c;
  };
  const ctxOf = (c) => {
    let ctx = null;
    try {
      ctx = c.getContext('2d', {desynchronized: true, alpha: true});
    } catch {
      // 使えない環境：ふつうのキャンバス
    }
    ctx ??= c.getContext('2d');
    if (ctx) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    }
    return ctx;
  };
  const setup = () => {
    base ??= make();
    ahead ??= make();
    bctx ??= ctxOf(base);
    actx ??= ctxOf(ahead);
    const r = Math.min(DPR_MAX, win.devicePixelRatio || 1);
    const w = Math.round(win.innerWidth * r),
      h = Math.round(win.innerHeight * r);
    if (base.width !== w || base.height !== h || dpr !== r) {
      dpr = r;
      for (const c of [base, ahead]) {
        c.width = w;
        c.height = h;
        c.style.width = `${win.innerWidth}px`;
        c.style.height = `${win.innerHeight}px`;
      }
      for (const ctx of [bctx, actx]) {
        if (!ctx) continue;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
      }
      redraw();
    }
    // Windows の「ペン先までの線」：使えれば 1 度だけ頼む（Chromium 94 以降・Windows）
    if (!presenterAsked && win.navigator?.ink?.requestPresenter) {
      presenterAsked = true;
      win.navigator.ink
        .requestPresenter({presentationArea: base})
        .then((p) => (presenter = p))
        .catch(() => {});
    }
  };

  // a・b は点、wa・wb はその太さ
  const segment = (ctx, s, a, b, wa, wb) => {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = (wa + wb) / 2;
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  };
  const dot = (ctx, s, a, w) => {
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(a[0], a[1], w / 2, 0, Math.PI * 2);
    ctx.fill();
  };
  /** i − 1 番目から i 番目の点までを描く */
  const segmentAt = (s, i) => segment(bctx, s, s.points[i - 1], s.points[i], liveWidth(s, i - 1), liveWidth(s, i));
  const drawStroke = (s) => {
    if (!bctx || !s.points.length) return;
    dot(bctx, s, s.points[0], liveWidth(s, 0));
    for (let i = 1; i < s.points.length; i++) segmentAt(s, i);
  };
  function redraw() {
    if (!bctx) return;
    bctx.clearRect(0, 0, win.innerWidth, win.innerHeight);
    for (const s of strokes) if (!s.hidden) drawStroke(s);
  }
  const clearAhead = () => {
    if (actx && aheadBox) actx.clearRect(aheadBox[0], aheadBox[1], aheadBox[2], aheadBox[3]);
    aheadBox = null;
  };

  /** 動きを受けた：間の点まで描き、予測の点を描き直し、OS にペン先までの線を頼む */
  const onMove = (e) => {
    const s = active;
    if (!s || e.pointerId !== s.pointer) return;
    const evs = e.getCoalescedEvents?.() ?? [];
    for (const ev of evs.length ? evs : [e]) {
      const pt = [ev.clientX, ev.clientY, pressureOf(ev)];
      const last = s.points[s.points.length - 1];
      if (last && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 0.3) continue;
      push(s, pt);
      if (bctx && last) segmentAt(s, s.points.length - 1);
    }
    clearAhead();
    if (presenter) {
      try {
        presenter.updateInkTrailStartPoint(e, {color: s.color, diameter: Math.max(1, s.width)});
      } catch {
        // 頼めないとき（ずれた位置など）は、予測の点で隠す
      }
    }
    const pred = e.getPredictedEvents?.() ?? [];
    if (!presenter && actx && pred.length) {
      let prev = s.points[s.points.length - 1];
      const w = liveWidth(s, s.points.length - 1); // 予測の点は、最後の点と同じ太さ
      let x0 = prev[0],
        y0 = prev[1],
        x1 = prev[0],
        y1 = prev[1];
      for (const ev of pred) {
        const pt = [ev.clientX, ev.clientY, prev[2]];
        segment(actx, s, prev, pt, w, w);
        prev = pt;
        x0 = Math.min(x0, pt[0]);
        y0 = Math.min(y0, pt[1]);
        x1 = Math.max(x1, pt[0]);
        y1 = Math.max(y1, pt[1]);
      }
      const m = s.width * 2 + 4;
      aheadBox = [x0 - m, y0 - m, x1 - x0 + m * 2, y1 - y0 + m * 2];
    }
  };
  const rawEvent = 'onpointerrawupdate' in win ? 'pointerrawupdate' : 'pointermove';

  const stop = () => {
    win.removeEventListener(rawEvent, onMove, true);
    win.removeEventListener('pointerup', stopFor, true);
    win.removeEventListener('pointercancel', stopFor, true);
    clearAhead();
    active = null;
  };
  function stopFor(e) {
    if (active && e.pointerId === active.pointer) stop();
  }

  return {
    /** 線を書き始めた（ページが書くと決めた）：この色・太さ（画面の px）・太さの変わり方で、書いている途中を描く。taper は書き始めを細くする長さ（px） */
    begin(e, {color, width, thinning = 0, taper = 0, sweet = 0, grain = 0, even = true}) {
      if (active) stop();
      setup();
      if (!bctx) return null;
      const s = {
        pointer: e.pointerId,
        color,
        width: Math.max(0.5, width),
        thinning,
        taper,
        sweet,
        grain,
        even,
        points: [],
        along: [],
        hidden: false
      };
      push(s, [e.clientX, e.clientY, pressureOf(e)]);
      dot(bctx, s, s.points[0], liveWidth(s, 0));
      strokes.push(s);
      active = s;
      win.addEventListener(rawEvent, onMove, true);
      win.addEventListener('pointerup', stopFor, true);
      win.addEventListener('pointercancel', stopFor, true);
      return s;
    },
    /** ページが線を描き終えた（または取りやめた）：その線を消す */
    done(s) {
      if (!s || s.hidden) return;
      if (active === s) stop();
      s.hidden = true;
      strokes.splice(strokes.indexOf(s), 1);
      redraw();
    },
    get rawEvent() {
      return rawEvent;
    }
  };
}
