// AI ペンの囲みを、囲んだ物にぴったり合わせる（v0.45.3）。副作用なし。
// 大まかに囲む（下線を引く）と、その中の「物」を見つけて、範囲をその物に合わせる：
// - PDF の文字：字の真ん中が囲みの中の字を取り、英単語は単語ごと、行の大部分を囲んだら行ごとに広げる
// - 図・手書き・写真・スキャンの字：ページの絵（ペンの線も描いたもの）の、地の色でない所のかたまり（つながった所）。
//   半分以上が囲みの中のかたまりを取る（囲みからはみ出た所も含めて、かたまりごと）
// 座標はどれもページの要素の中の px（左上が 0）。文字の位置は pdf.js の textContent.items と viewport.transform から出す
import {boundsOfPts, inPoly, mulTransform} from './ai-mark.js';

/** 合わせた範囲のまわりの余白（px） */
export const SNAP_PAD = 4;
/** 絵を調べる升目の、長い辺の数（細かいほど正確で、遅い） */
export const GRID_MAX = 200;
/** 囲みのまわりに、どれだけ広く絵を調べるか（囲みの大きさに対する割合）。はみ出たかたまりを丸ごと取るため */
export const LOOK_AROUND = 0.35;

const LATIN = /[A-Za-z0-9À-ɏ'’-]/;

/**
 * PDF の字を 1 字ずつの四角にする（横書き）。縦書き・斜めの字は、まとまりを 1 つの四角にする。
 * 戻り値 [{item, index, ch, left, top, right, bottom, cx, cy, h}]。item は items の番号、index はその中の字の番号（まとまりは -1）
 */
export function glyphBoxes(items, vt, scale) {
  const out = [];
  (items ?? []).forEach((it, item) => {
    if (typeof it?.str !== 'string' || !it.str || !it.transform) return;
    const t = mulTransform(vt, it.transform);
    const fh = Math.hypot(t[2], t[3]) || 1;
    const horizontal = Math.abs(t[1]) < 1e-6 && Math.abs(t[2]) < 1e-6 && t[0] > 0;
    // 字の上は基準線から字の高さの 0.88、下は 0.18（ふつうの字形のアセンダー・ディセンダー）
    const top = t[5] - fh * 0.88,
      bottom = t[5] + fh * 0.18;
    if (horizontal) {
      const chars = [...it.str];
      const w = (it.width ?? 0) * scale || fh * chars.length;
      const step = w / chars.length;
      chars.forEach((ch, index) => {
        const left = t[4] + index * step;
        out.push({
          item,
          index,
          ch,
          left,
          top,
          right: left + step,
          bottom,
          cx: left + step / 2,
          cy: (top + bottom) / 2,
          h: fh
        });
      });
    } else {
      const w = Math.max(fh, (it.width ?? 0) * scale);
      // 縦書きなどは、まとまりの真ん中で見る（字の向きが分からないので、基準点のまわりの四角）
      out.push({
        item,
        index: -1,
        ch: it.str,
        left: t[4] - fh / 2,
        top: t[5] - w,
        right: t[4] + fh / 2,
        bottom: t[5],
        cx: t[4],
        cy: t[5] - fh / 2,
        h: fh
      });
    }
  });
  return out;
}

/**
 * 取った字を、英単語は単語ごと、行（まとまり）の大部分（8 割）を取ったら行ごとに広げる。
 * picked は glyphBoxes の番号の Set。広げた Set を返す
 */
export function growGlyphs(glyphs, picked) {
  const out = new Set(picked);
  const byItem = new Map();
  glyphs.forEach((g, i) => {
    if (!byItem.has(g.item)) byItem.set(g.item, []);
    byItem.get(g.item).push(i);
  });
  for (const idx of byItem.values()) {
    if (!idx.some((i) => out.has(i))) continue;
    // 英単語：単語の字を 1 つでも取ったら、単語の字を全部取る
    let word = [];
    const flush = () => {
      if (word.some((i) => out.has(i))) for (const i of word) out.add(i);
      word = [];
    };
    for (const i of idx) {
      if (LATIN.test(glyphs[i].ch)) word.push(i);
      else flush();
    }
    flush();
    // 行の大部分：空白でない字の 8 割を取ったら、行ごと
    const real = idx.filter((i) => glyphs[i].ch.trim());
    if (real.length && real.filter((i) => out.has(i)).length >= real.length * 0.8) for (const i of idx) out.add(i);
  }
  return out;
}

/**
 * 下線の上の行の字：線の横の幅にかかる字のうち、線にいちばん近い（ふつうは線のすぐ上の）行の字。
 * pts は引いた線の点、lineH は字の高さの見当。glyphs の番号の Set を返す
 */
export function glyphsAboveLine(glyphs, pts, lineH) {
  const b = boundsOfPts(pts);
  const y = pts.reduce((s, [, py]) => s + py, 0) / pts.length;
  const slack = 0; // 字の真ん中が線の幅の中にある字だけ
  const near = [];
  glyphs.forEach((g, i) => {
    if (!g.ch.trim() || g.cx < b.left - slack || g.cx > b.right + slack) return;
    // 字の下（基準線あたり）が、線より上 1.8 行から、線より下 0.6 行の間
    const base = g.bottom - g.h * 0.18;
    if (base < y - lineH * 1.8 || base > y + lineH * 0.6) return;
    near.push({i, d: base <= y + lineH * 0.15 ? y - base : (base - y) * 3, base}); // 線より下の行は遠いとみなす
  });
  if (!near.length) return new Set();
  near.sort((a, c) => a.d - c.d);
  const best = near[0].base;
  return new Set(near.filter((n) => Math.abs(n.base - best) <= lineH * 0.4).map((n) => n.i));
}

/**
 * 絵の升目（地の色でない所が 1）から、つながったかたまりを探す（斜めもつながりとみなす）。間が gap 升までの所は 1 つにまとめる
 * （字や線の切れ目で、1 つの図がばらばらにならないように）。
 * grid {cols, rows, cells: Uint8Array}。戻り値 [{cells: [番号…], left, top, right, bottom}]（升の番号・升の座標）
 */
export function findBlobs({cols, rows, cells}, gap = 1) {
  const reach = gap + 1;
  const seen = new Uint8Array(cols * rows);
  const blobs = [];
  for (let start = 0; start < cells.length; start++) {
    if (!cells[start] || seen[start]) continue;
    const blob = {cells: [], left: cols, top: rows, right: -1, bottom: -1};
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const k = stack.pop();
      const x = k % cols,
        y = (k - x) / cols;
      blob.cells.push(k);
      if (x < blob.left) blob.left = x;
      if (x > blob.right) blob.right = x;
      if (y < blob.top) blob.top = y;
      if (y > blob.bottom) blob.bottom = y;
      for (let dy = -reach; dy <= reach; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -reach; dx <= reach; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= cols) continue;
          const n = ny * cols + nx;
          if (cells[n] && !seen[n]) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    blobs.push(blob);
  }
  return blobs;
}

/** 囲み（下線）で取る PDF の字（単語・行に広げたもの）。glyphs の番号の Set */
export function pickGlyphs({kind, pts, glyphs = [], lineH = 16}) {
  let picked = new Set();
  if (kind === 'circle') glyphs.forEach((g, i) => g.ch.trim() && inPoly(pts, g.cx, g.cy) && picked.add(i));
  else picked = glyphsAboveLine(glyphs, pts, lineH);
  return growGlyphs(glyphs, picked);
}

/**
 * 囲みをぴったりに合わせる。
 * @param {{kind: 'circle' | 'line', pts: number[][], glyphs?: ReturnType<typeof glyphBoxes>, lineH?: number,
 *   grid?: {cols: number, rows: number, cells: Uint8Array, left: number, top: number, cell: number} | null,
 *   w?: number, h?: number, pad?: number}} o
 *   grid の left・top は升目の左上（ページの px）、cell は 1 升の大きさ（px）
 * @returns {{region: {left, top, right, bottom}, glyphs: Set<number>, blobs: number} | null} 何も見つからなければ null
 */
export function snapMark({
  kind,
  pts,
  glyphs = [],
  lineH = 16,
  grid = null,
  w = Infinity,
  h = Infinity,
  pad = SNAP_PAD
}) {
  if (!Array.isArray(pts) || pts.length < 2) return null;
  const inside = (x, y) => inPoly(pts, x, y);
  // 下線のときの図・手書きは、線の上の帯（1 行半）で見る
  const b = boundsOfPts(pts);
  const band = {left: b.left, top: b.top - lineH * 1.6, right: b.right, bottom: b.bottom + lineH * 0.2};
  const inBand = (x, y) => x >= band.left && x <= band.right && y >= band.top && y <= band.bottom;
  const within = kind === 'circle' ? inside : inBand;

  // ① PDF の字
  const picked = pickGlyphs({kind, pts, glyphs, lineH});

  const box = {left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity};
  const add = (l, t, r, bt) => {
    box.left = Math.min(box.left, l);
    box.top = Math.min(box.top, t);
    box.right = Math.max(box.right, r);
    box.bottom = Math.max(box.bottom, bt);
  };
  // 字は、続いた字のまとまり（行の中の 1 続き）ごとに四角にし、左右の端を絵の字のすき間に合わせる
  // （字の幅は均等として見積もっているので、幅の違う字体では端が隣の字にかかる）
  for (const run of glyphRuns(glyphs, picked)) {
    const r = grid?.cells ? fitRunToGaps(run, grid) : run;
    add(r.left, r.top, r.right, r.bottom);
  }

  // ② 図・手書き・写真：半分以上が囲みの中のかたまり。PDF の字の所は字として取ったので、絵では見ない
  let blobCount = 0;
  if (grid?.cells) {
    const {cols, rows, cell, left: gl, top: gt} = grid;
    const cells = new Uint8Array(grid.cells);
    if (glyphs.length)
      for (const g of glyphs) {
        const x0 = Math.max(0, Math.floor((g.left - gl) / cell)),
          x1 = Math.min(cols - 1, Math.floor((g.right - gl) / cell));
        const y0 = Math.max(0, Math.floor((g.top - gt) / cell)),
          y1 = Math.min(rows - 1, Math.floor((g.bottom - gt) / cell));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cells[y * cols + x] = 0;
      }
    for (const blob of findBlobs({cols, rows, cells})) {
      let n = 0;
      for (const k of blob.cells) {
        const x = k % cols,
          y = (k - x) / cols;
        if (within(gl + (x + 0.5) * cell, gt + (y + 0.5) * cell)) n++;
      }
      const share = n / blob.cells.length;
      // 調べた所の端にかかるかたまりは、外にまだ続いているかもしれないので、もっと多く（7 割）囲んだときだけ取る
      const edge = blob.left === 0 || blob.top === 0 || blob.right === cols - 1 || blob.bottom === rows - 1;
      // ごく小さいもの（ごみ・点）は、それだけでは範囲にしない
      if (blob.cells.length < 3 || share < (edge ? 0.7 : 0.5)) continue;
      blobCount++;
      add(gl + blob.left * cell, gt + blob.top * cell, gl + (blob.right + 1) * cell, gt + (blob.bottom + 1) * cell);
    }
  }
  if (!Number.isFinite(box.left)) return null;
  return {
    region: {
      left: Math.max(0, box.left - pad),
      top: Math.max(0, box.top - pad),
      right: Math.min(w, box.right + pad),
      bottom: Math.min(h, box.bottom + pad)
    },
    glyphs: picked,
    blobs: blobCount
  };
}

/** 取った字を、行の中の続いた字ごとの四角にする（空白は端にしない）。[{left, top, right, bottom, step}] */
export function glyphRuns(glyphs, picked) {
  const runs = [];
  let run = null;
  for (const i of [...picked].sort((a, b) => a - b)) {
    const g = glyphs[i];
    if (!g.ch.trim()) continue;
    const step = g.right - g.left;
    if (run && run.item === g.item && g.index >= 0 && run.last === g.index - 1) {
      run.right = g.right;
      run.last = g.index;
    } else if (
      run &&
      run.item === g.item &&
      g.index >= 0 &&
      glyphs[i - 1] &&
      !glyphs[i - 1].ch.trim() &&
      run.last === g.index - 2
    ) {
      run.right = g.right; // 1 つの空白をはさんだ続き（英文の単語の間）
      run.last = g.index;
    } else {
      run = {item: g.item, last: g.index, left: g.left, top: g.top, right: g.right, bottom: g.bottom, step};
      runs.push(run);
    }
  }
  return runs;
}

/**
 * 字のまとまりの左右の端を、絵の中の字のすき間（その行の高さで、何も描いていない縦の列）に合わせる。
 * 見積もった端から字の幅の 6 割以内にすき間がなければ、そのまま
 */
export function fitRunToGaps(run, {cols, rows, cells, left: gl, top: gt, cell}) {
  const y0 = Math.max(0, Math.floor((run.top - gt) / cell)),
    y1 = Math.min(rows - 1, Math.floor((run.bottom - gt) / cell));
  if (y1 < y0) return run;
  const empty = (x) => {
    if (x < 0 || x >= cols) return false; // 調べた所の外は分からない（すき間とみなさない）
    for (let y = y0; y <= y1; y++) if (cells[y * cols + x]) return false;
    return true;
  };
  const reach = Math.max(1, Math.round((run.step * 0.6) / cell));
  const nearestGap = (x) => {
    for (let d = 0; d <= reach; d++) {
      if (empty(x - d)) return x - d;
      if (empty(x + d)) return x + d;
    }
    return null;
  };
  const out = {...run};
  const lx = nearestGap(Math.round((run.left - gl) / cell));
  if (lx !== null) {
    let x = lx;
    while (x + 1 < cols && empty(x + 1) && (x + 1 - lx) * cell < run.step) x++; // すき間の右の端（字の始まりの手前）
    out.left = gl + (x + 1) * cell;
  }
  const rx = nearestGap(Math.round((run.right - gl) / cell));
  if (rx !== null) {
    let x = rx;
    while (x - 1 >= 0 && empty(x - 1) && (rx - (x - 1)) * cell < run.step) x--; // すき間の左の端（字の終わりのすぐ後）
    out.right = gl + x * cell;
  }
  if (out.right - out.left < run.step * 0.5) return run; // 合わせると細くなりすぎる：見積もりのまま
  return out;
}

/** 取った字をつないだ文字（items の順。行が変わったら改行） */
export function glyphText(glyphs, picked) {
  let out = '';
  let last = null;
  const order = [...picked].sort((a, b) => a - b);
  for (const i of order) {
    const g = glyphs[i];
    if (last && g.item !== last.item && Math.abs(g.bottom - last.bottom) > g.h * 0.5 && !out.endsWith('\n'))
      out += '\n';
    out += g.ch;
    last = g;
  }
  return out.replace(/[ \t]+\n/g, '\n').trim();
}

/** 絵を調べる所（囲みと、取る字のまわりを LOOK_AROUND だけ広げた所。ページの中）と、1 升の大きさ */
export function lookArea(pts, {w = Infinity, h = Infinity, lineH = 16, kind = 'circle', glyphs = []} = {}) {
  const b = boundsOfPts(pts);
  if (kind !== 'circle') b.top -= lineH * 1.6;
  // 単語・行に広げた字が囲みの外まで出ていれば、そこまで調べる（字の端をすき間に合わせるため。両側に字 1 つぶん）
  for (const i of pickGlyphs({kind, pts, glyphs, lineH})) {
    const g = glyphs[i];
    const m = g.right - g.left;
    b.left = Math.min(b.left, g.left - m);
    b.right = Math.max(b.right, g.right + m);
    b.top = Math.min(b.top, g.top);
    b.bottom = Math.max(b.bottom, g.bottom);
  }
  const mx = (b.right - b.left) * LOOK_AROUND + 8,
    my = (b.bottom - b.top) * LOOK_AROUND + 8;
  const area = {
    left: Math.max(0, b.left - mx),
    top: Math.max(0, b.top - my),
    right: Math.min(w, b.right + mx),
    bottom: Math.min(h, b.bottom + my)
  };
  const cell = Math.max(1, Math.max(area.right - area.left, area.bottom - area.top) / GRID_MAX);
  return {...area, cell};
}

/**
 * 画素（RGBA）を升目にする：地の色（ページのいちばん多い明るい色の近く）と違う所を 1 に。
 * data は width × height の RGBA、1 画素が 1 升
 */
export function inkCells(data, width, height) {
  const cells = new Uint8Array(width * height);
  // 地の色：明るさのいちばん多い値（ふつうは白。色の付いた紙・スライドの地にも合う）
  const hist = new Uint32Array(64);
  const lum = new Uint8Array(width * height);
  for (let i = 0, k = 0; k < lum.length; i += 4, k++) {
    lum[k] = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0;
    hist[lum[k] >> 2]++;
  }
  let bg = 63;
  for (let v = 0; v < 64; v++) if (hist[v] > hist[bg]) bg = v;
  const bgLum = bg * 4 + 2;
  for (let i = 0, k = 0; k < lum.length; i += 4, k++) {
    const sat = Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
    if (Math.abs(lum[k] - bgLum) > 28 || sat > 60) cells[k] = 1;
  }
  return cells;
}

/**
 * 囲んだ線から、合わせた四角へ形を変える途中の点（t は 0〜1）。from は描いた線の点、to は四角の角を丸めた形の点で、
 * どちらも同じ数（n）に並べ直してから混ぜる。四角の点は、描いた線の始まりにいちばん近い所から始める（ねじれないように）
 */
export function resample(pts, n, closed = true) {
  const path = closed ? [...pts, pts[0]] : pts;
  const len = [0];
  for (let i = 1; i < path.length; i++)
    len.push(len[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const total = len.at(-1) || 1;
  const out = [];
  let j = 1;
  for (let k = 0; k < n; k++) {
    const d = (total * k) / (closed ? n : n - 1);
    while (j < path.length - 1 && len[j] < d) j++;
    const seg = len[j] - len[j - 1] || 1;
    const t = Math.min(1, Math.max(0, (d - len[j - 1]) / seg));
    out.push([path[j - 1][0] + (path[j][0] - path[j - 1][0]) * t, path[j - 1][1] + (path[j][1] - path[j - 1][1]) * t]);
  }
  return out;
}

/** 角を丸めた四角の輪郭の点（時計回り、左上の丸みの終わりから）。r は角の丸み */
export function roundRectPts({left, top, right, bottom}, r = 10, perCorner = 6) {
  const rr = Math.max(0, Math.min(r, (right - left) / 2, (bottom - top) / 2));
  const corners = [
    [right - rr, top + rr, -Math.PI / 2],
    [right - rr, bottom - rr, 0],
    [left + rr, bottom - rr, Math.PI / 2],
    [left + rr, top + rr, Math.PI]
  ];
  const out = [];
  for (const [cx, cy, a0] of corners)
    for (let k = 0; k <= perCorner; k++) {
      const a = a0 + ((Math.PI / 2) * k) / perCorner;
      out.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
    }
  return out;
}

/** 描いた線（from）と四角（to）を同じ数の点にそろえる。to の始まりを from の始まりに近い所へ回し、向きもそろえる */
export function morphPair(fromPts, rect, {n = 96, closed = true, r = 10} = {}) {
  const from = resample(fromPts, n, closed);
  let to = resample(roundRectPts(rect, r), n, true);
  // 向き：描いた線が反時計回りなら、四角も反時計回りに
  let area = 0;
  for (let i = 0; i < from.length; i++) {
    const [x1, y1] = from[i];
    const [x2, y2] = from[(i + 1) % from.length];
    area += x1 * y2 - x2 * y1;
  }
  if (area < 0) to = to.reverse();
  let best = 0,
    bestD = Infinity;
  to.forEach(([x, y], i) => {
    const d = Math.hypot(x - from[0][0], y - from[0][1]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  to = [...to.slice(best), ...to.slice(0, best)];
  return {from, to};
}

/** 2 つの点の並びの間（t は 0〜1）の SVG の path */
export function lerpPath(from, to, t, close = true) {
  const pts = from.map(([x, y], i) => [x + (to[i][0] - x) * t, y + (to[i][1] - y) * t]);
  return `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}${close ? 'Z' : ''}`;
}
