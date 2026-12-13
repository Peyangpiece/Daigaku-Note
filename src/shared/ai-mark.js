// AI ペン（v0.39.0）の計算：なぞった線が「囲み」か「下線」か、聞く範囲、範囲の中の PDF の文字、答えの書式。副作用なし。
// 座標はどれもページの要素の中の px（左上が 0）。文字の位置は pdf.js の getTextContent の items と viewport.transform から出す

/** 点 (x, y) が多角形 poly（[[x, y]…]）の中か（偶奇の規則） */
export function inPoly(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 点の並びを囲む四角 {left, top, right, bottom} */
export function boundsOfPts(pts) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const [x, y] of pts) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return {left, top, right, bottom};
}

/** これより小さいなぞりは、押しただけとして何もしない（px） */
export const MARK_MIN = 10;

/**
 * なぞった線の種類：'circle'（囲み：始めと終わりが近く、縦にも横にも広がる）、'line'（下線）、null（短すぎる）
 */
export function markKind(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return null;
  const b = boundsOfPts(pts);
  const w = b.right - b.left,
    h = b.bottom - b.top;
  if (Math.max(w, h) < MARK_MIN) return null;
  const [sx, sy] = pts[0];
  const [ex, ey] = pts.at(-1);
  const gap = Math.hypot(ex - sx, ey - sy);
  return pts.length >= 4 && Math.min(w, h) >= 12 && gap <= 0.45 * Math.max(w, h) ? 'circle' : 'line';
}

/**
 * 聞く範囲（四角）。囲みはその四角。下線は、線の上の 1 行半ぶん（lineH は字の高さ）。pad はまわりの余白。
 * 戻り値はページ（w × h）の中に収める
 */
export function markRegion(kind, pts, {lineH = 16, w = Infinity, h = Infinity, pad = 4} = {}) {
  const b = boundsOfPts(pts);
  const r =
    kind === 'circle'
      ? {left: b.left - pad, top: b.top - pad, right: b.right + pad, bottom: b.bottom + pad}
      : {left: b.left - pad, top: b.top - lineH * 1.5, right: b.right + pad, bottom: b.bottom + lineH * 0.3};
  return {
    left: Math.max(0, r.left),
    top: Math.max(0, r.top),
    right: Math.min(w, r.right),
    bottom: Math.min(h, r.bottom)
  };
}

/** 2 つの変換行列（[a, b, c, d, e, f]）の積 m1 × m2（pdf.js の Util.transform と同じ） */
export function mulTransform(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ];
}

/** ページの文字の高さの真ん中の値（px）。下線の上の行の高さの見当に使う。文字がなければ fallback */
export function typicalHeight(items, vt, fallback = 16) {
  const hs = [];
  for (const it of items ?? []) {
    if (!it?.str?.trim() || !it.transform) continue;
    const t = mulTransform(vt, it.transform);
    const hh = Math.hypot(t[2], t[3]);
    if (hh > 0) hs.push(hh);
  }
  if (!hs.length) return fallback;
  hs.sort((a, b) => a - b);
  return hs[Math.floor(hs.length / 2)];
}

/**
 * 範囲の中の PDF の文字（pdf.js の textContent.items。vt は viewport.transform、scale は viewport.scale）。
 * 横書きの字は 1 字ずつ、字の真ん中が範囲の中かを見る（行の途中まで囲んでも、その字だけ取る）。
 * 縦書き・斜めの字は、まとまりの真ん中で見る。inside(x, y) は範囲の中か
 */
export function textInRegion(items, vt, scale, inside) {
  let out = '';
  let lastY = null;
  for (const it of items ?? []) {
    if (typeof it?.str !== 'string' || !it.transform) continue;
    const t = mulTransform(vt, it.transform);
    const fh = Math.hypot(t[2], t[3]) || 1;
    const horizontal = Math.abs(t[1]) < 1e-6 && Math.abs(t[2]) < 1e-6 && t[0] > 0;
    let got = '';
    if (horizontal && it.str.length) {
      const chars = [...it.str];
      const w = (it.width ?? 0) * scale || fh * chars.length;
      const step = w / chars.length;
      const cy = t[5] - fh / 2;
      chars.forEach((ch, i) => {
        if (inside(t[4] + (i + 0.5) * step, cy)) got += ch;
      });
    } else if (inside(t[4], t[5] - fh / 2)) got = it.str;
    if (got.trim()) {
      // 行が変わったら改行（字の高さの半分より下へ動いた）
      if (lastY !== null && Math.abs(t[5] - lastY) > fh * 0.5 && !out.endsWith('\n')) out += '\n';
      out += got;
      lastY = t[5];
    }
    if (it.hasEOL && got && !out.endsWith('\n')) out += '\n';
  }
  return out.replace(/[ \t]+\n/g, '\n').trim();
}

/** ページの本文（getTextContent の items を行ごとにつなぐ） */
export function pageText(items) {
  return (items ?? [])
    .map((it) => (typeof it?.str === 'string' ? it.str : '') + (it?.hasEOL ? '\n' : ''))
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 範囲の外にはみ出さない、聞く範囲の絵の倍率（長い辺を max px 以下に。小さい範囲は 2 倍まで） */
export function cropScale(w, h, max = 1024) {
  const long = Math.max(1, w, h);
  return Math.min(2, max / long);
}

/** よく聞くこと（パネルのボタン） */
export const QUICK_ASKS = [
  ['explain', '説明して', 'ここを説明して'],
  ['easy', 'やさしく', 'ここを、はじめて学ぶ人にもわかるように、やさしく説明して'],
  ['example', '例を出して', 'ここの具体例を出して説明して'],
  ['terms', '用語の意味', 'ここに出てくる用語の意味を教えて']
];

/**
 * 答えの文章を、画面に出す部品に分ける（HTML は作らない。描く側が esc する）。
 * 行ごとに {type: 'li' | 'p', general: ［一般］の行か, parts: [{t: 'text' | 'bold' | 'page', v}]}。
 * 「(p.3)」「（p.3・p.4）」はページへ飛ぶ印（page）、**…** は太字
 */
export function answerBlocks(answer) {
  const blocks = [];
  for (const raw of String(answer ?? '').split('\n')) {
    let line = raw.trim();
    if (!line) continue;
    let type = 'p';
    if (/^[-・*]\s+/.test(line)) {
      type = 'li';
      line = line.replace(/^[-・*]\s+/, '');
    }
    let general = false;
    if (line.startsWith('［一般］') || line.startsWith('[一般]')) {
      general = true;
      line = line.replace(/^(［一般］|\[一般\])\s*/, '');
    }
    blocks.push({type, general, parts: inlineParts(line)});
  }
  return blocks;
}

function inlineParts(line) {
  const parts = [];
  // **太字** と ページの印（p.12、P.3、pp. は使わない）
  const re = /\*\*(.+?)\*\*|[(（]\s*(p\.\s*\d+(?:\s*[-–・,、]\s*(?:p\.\s*)?\d+)*)\s*[)）]/g;
  let at = 0;
  for (const m of line.matchAll(re)) {
    if (m.index > at) parts.push({t: 'text', v: line.slice(at, m.index)});
    if (m[1] !== undefined) parts.push({t: 'bold', v: m[1]});
    else for (const n of m[2].match(/\d+/g)) parts.push({t: 'page', v: Number(n)});
    at = m.index + m[0].length;
  }
  if (at < line.length) parts.push({t: 'text', v: line.slice(at)});
  return parts;
}
