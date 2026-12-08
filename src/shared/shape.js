// 手書きの図形をきれいな形に直す（書き終わりでペン先を止めたとき。viewer/ink.js）。副作用なし。
// 直す形：直線・折れ線（くの字・ジグザグ）・矢印・円・楕円・三角形・四角形（長方形・正方形・ひし形など）・多角形（五角形〜八角形）・星・ハート
// 閉じた形は、候補の形（楕円・角を拾った多角形・星・ハート）をそれぞれ当てはめ、書いた線との離れ（双方向の平均の距離）が
// いちばん小さく、許せる範囲のものを選ぶ。開いた形は、まっすぐさ・角の数で決める。どれにも当たらなければ null（直さない）
// points は [[x, y, …], …]（座標の向きは問わない。ハートの上下だけ yUp で決める）。戻りは {kind, points: [[x, y], …]}（線の点の並び）

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function pathLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return s;
}

function bounds(pts) {
  const xs = pts.map((p) => p[0]),
    ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs),
    y0 = Math.min(...ys);
  return {x0, y0, x1: Math.max(...xs), y1: Math.max(...ys), w: Math.max(...xs) - x0, h: Math.max(...ys) - y0};
}

/** 折れ線を n 個の等間隔の点にする */
export function resample(pts, n) {
  const total = pathLength(pts);
  if (!total || pts.length < 2) return pts.map((p) => [p[0], p[1]]);
  const step = total / (n - 1);
  const out = [[pts[0][0], pts[0][1]]];
  let acc = 0;
  for (let i = 1; i < pts.length && out.length < n; i++) {
    let a = pts[i - 1];
    const b = pts[i];
    let seg = dist(a, b);
    while (acc + seg >= step && out.length < n) {
      const t = (step - acc) / seg;
      const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      out.push(q);
      a = q;
      seg = dist(a, b);
      acc = 0;
    }
    acc += seg;
  }
  while (out.length < n) out.push([pts.at(-1)[0], pts.at(-1)[1]]);
  return out;
}

/** 角を拾う（Douglas–Peucker）。戻りは残した点 */
export function corners(pts, eps) {
  if (pts.length < 3) return pts.slice();
  let far = 0,
    at = 0;
  const [a, b] = [pts[0], pts.at(-1)];
  const len = dist(a, b);
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = len ? Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len : dist(p, a);
    if (d > far) {
      far = d;
      at = i;
    }
  }
  if (far <= eps) return [a, b];
  return [...corners(pts.slice(0, at + 1), eps).slice(0, -1), ...corners(pts.slice(at), eps)];
}

/** 線分 a–b と点 p の距離 */
function segDist(p, a, b) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** 点 p から折れ線 poly までの距離 */
function polyDist(p, poly) {
  let d = Infinity;
  for (let i = 1; i < poly.length; i++) d = Math.min(d, segDist(p, poly[i - 1], poly[i]));
  return d;
}

/** 2 つの線の離れ：お互いの点から相手の線までの距離の平均（両方向の大きいほう） */
export function gap(drawn, shape) {
  const a = resample(drawn, 48),
    b = resample(shape, 48);
  const one = a.reduce((s, p) => s + polyDist(p, shape), 0) / a.length;
  const two = b.reduce((s, p) => s + polyDist(p, drawn), 0) / b.length;
  return Math.max(one, two);
}

/** 頂点を結んだ折れ線を、点を細かく入れて描きやすくする（角を丸めない） */
function densify(poly, step) {
  const out = [poly[0]];
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1],
      b = poly[i];
    const n = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let k = 1; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    out.push([b[0], b[1]]);
  }
  return out;
}

const close = (poly) => [...poly, poly[0]];

/** 楕円（中心・半径・向き）。n 個の点。最後に始めの点へ戻る */
function ellipse(cx, cy, a, b, rot, n = 96) {
  const out = [];
  const c = Math.cos(rot),
    s = Math.sin(rot);
  for (let k = 0; k <= n; k++) {
    const t = (Math.PI * 2 * k) / n;
    const u = a * Math.cos(t),
      v = b * Math.sin(t);
    out.push([cx + u * c - v * s, cy + u * s + v * c]);
  }
  return out;
}

/** 角度を、水平・垂直に近ければ合わせる（6° 以内） */
function snapAngle(rot) {
  const q = Math.PI / 2;
  const r = Math.round(rot / q) * q;
  return Math.abs(rot - r) < (6 * Math.PI) / 180 ? r : rot;
}

/** 閉じた線に楕円を当てはめる（重心と分散の主軸） */
function fitEllipse(pts) {
  const n = pts.length;
  const cx = pts.reduce((s, p) => s + p[0], 0) / n,
    cy = pts.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0,
    syy = 0,
    sxy = 0;
  for (const [x, y] of pts) {
    sxx += (x - cx) ** 2;
    syy += (y - cy) ** 2;
    sxy += (x - cx) * (y - cy);
  }
  sxx /= n;
  syy /= n;
  sxy /= n;
  let rot = snapAngle(0.5 * Math.atan2(2 * sxy, sxx - syy));
  const c = Math.cos(rot),
    s = Math.sin(rot);
  // 主軸の向きで測った広がり（等間隔の点の楕円では、標準偏差 × √2 が半径）
  let su = 0,
    sv = 0;
  for (const [x, y] of pts) {
    su += ((x - cx) * c + (y - cy) * s) ** 2;
    sv += (-(x - cx) * s + (y - cy) * c) ** 2;
  }
  let a = Math.sqrt((2 * su) / n),
    b = Math.sqrt((2 * sv) / n);
  // ほぼ丸いなら円にする
  const round = Math.min(a, b) / Math.max(a, b) > 0.86;
  if (round) {
    a = b = (a + b) / 2;
    rot = 0;
  }
  return {kind: round ? 'circle' : 'ellipse', points: ellipse(cx, cy, a, b, rot)};
}

/** 角の間の線がどれもまっすぐか（辺から離れる量の平均が、辺の長さの tol まで。弧は真ん中がふくらむので大きくなる）。v は pts の中の点（corners の結果） */
function straightSides(pts, v, tol = 0.025) {
  let from = pts.indexOf(v[0]);
  for (let i = 1; i < v.length; i++) {
    const to = i === v.length - 1 ? pts.lastIndexOf(v[i]) : pts.indexOf(v[i], from);
    if (from < 0 || to < 0) return false;
    const len = dist(v[i - 1], v[i]);
    let sum = 0;
    for (let k = from; k <= to; k++) sum += segDist(pts[k], v[i - 1], v[i]);
    if (sum / Math.max(1, to - from + 1) > len * tol) return false;
    from = to;
  }
  return true;
}

/** 内角（度）。頂点 b で a–b–c がなす角 */
function angleAt(a, b, c) {
  const v1 = [a[0] - b[0], a[1] - b[1]],
    v2 = [c[0] - b[0], c[1] - b[1]];
  const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

/** 閉じた線の角（多角形の頂点）。書き始めの位置に角がなくてもよいよう、いちばん遠い点から回し直して拾う */
function closedCorners(pts, eps) {
  const c = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  let far = 0;
  pts.forEach((p, i) => {
    if (dist(p, c) > dist(pts[far], c)) far = i;
  });
  const ring = [...pts.slice(far), ...pts.slice(0, far), pts[far]];
  const v = corners(ring, eps).slice(0, -1);
  // 書き終わりが書き始めに重なった所などで、ほとんど同じ位置の角が 2 つできたら 1 つにする
  for (let i = v.length - 1; i > 0 && v.length > 3; i--) if (dist(v[i], v[i - 1]) < eps) v.splice(i, 1);
  v.ring = ring;
  // ほとんどまっすぐな頂点（170° より開いた角）は外す
  for (let changed = true; changed && v.length > 3; ) {
    changed = false;
    for (let i = 0; i < v.length; i++) {
      if (angleAt(v[(i + v.length - 1) % v.length], v[i], v[(i + 1) % v.length]) > 160) {
        v.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return v;
}

/** 四角形を整える：角がどれも直角に近ければ長方形（辺の向きは水平・垂直に合わせる）。正方形に近ければ正方形 */
function tidyQuad(v) {
  const right = v.every((p, i) => Math.abs(angleAt(v[(i + 3) % 4], p, v[(i + 1) % 4]) - 90) < 18);
  if (!right) return {kind: 'quad', poly: v};
  const cx = v.reduce((s, p) => s + p[0], 0) / 4,
    cy = v.reduce((s, p) => s + p[1], 0) / 4;
  // 向き：いちばん長い辺の向き
  let best = 0;
  for (let i = 0; i < 4; i++) if (dist(v[i], v[(i + 1) % 4]) > dist(v[best], v[(best + 1) % 4])) best = i;
  const e = [v[(best + 1) % 4][0] - v[best][0], v[(best + 1) % 4][1] - v[best][1]];
  const rot = snapAngle(Math.atan2(e[1], e[0]));
  const c = Math.cos(rot),
    s = Math.sin(rot);
  const us = v.map(([x, y]) => (x - cx) * c + (y - cy) * s),
    vs = v.map(([x, y]) => -(x - cx) * s + (y - cy) * c);
  let hw = (Math.max(...us) - Math.min(...us)) / 2,
    hh = (Math.max(...vs) - Math.min(...vs)) / 2;
  const square = Math.min(hw, hh) / Math.max(hw, hh) > 0.88;
  if (square) hw = hh = (hw + hh) / 2;
  const at = (u, w) => [cx + u * c - w * s, cy + u * s + w * c];
  return {kind: square ? 'square' : 'rectangle', poly: [at(-hw, -hh), at(hw, -hh), at(hw, hh), at(-hw, hh)]};
}

/** 星（とがりが 5 つ）：角が 10 個で、中心からの遠さが交互に大きい・小さい */
function fitStar(v) {
  if (v.length !== 10) return null;
  const cx = v.reduce((s, p) => s + p[0], 0) / 10,
    cy = v.reduce((s, p) => s + p[1], 0) / 10;
  const r = v.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
  const odd = r.filter((_, i) => i % 2),
    even = r.filter((_, i) => !(i % 2));
  const [outer, inner] = Math.min(...odd) > Math.max(...even) ? [odd, even] : [even, odd];
  if (Math.min(...outer) <= Math.max(...inner)) return null;
  const R = outer.reduce((s, x) => s + x, 0) / 5,
    ri = inner.reduce((s, x) => s + x, 0) / 5;
  const first = v[r.indexOf(outer[0])];
  const a0 = Math.atan2(first[1] - cy, first[0] - cx);
  // 書いた向き（時計回りか）に合わせる
  const turn = Math.sign(v.reduce((s, p, i) => s + (p[0] * v[(i + 1) % 10][1] - v[(i + 1) % 10][0] * p[1]), 0));
  const poly = [];
  for (let k = 0; k < 10; k++) {
    const rad = k % 2 ? ri : R;
    const a = a0 + (turn * Math.PI * k) / 5;
    poly.push([cx + rad * Math.cos(a), cy + rad * Math.sin(a)]);
  }
  return {kind: 'star', poly};
}

/** ハート（上が 2 つのふくらみ、下がとがる）を、書いた線の外枠に合わせて作る */
function heartIn(b, yUp) {
  const out = [];
  for (let k = 0; k <= 96; k++) {
    const t = (Math.PI * 2 * k) / 96;
    // よく知られたハートの曲線（x: -16〜16、y: -17〜12。上向きが +）
    const x = 16 * Math.sin(t) ** 3;
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    const fx = (x + 16) / 32,
      fy = (y + 17) / 29;
    out.push([b.x0 + fx * b.w, yUp ? b.y0 + fy * b.h : b.y1 - fy * b.h]);
  }
  return out;
}

/**
 * 手書きの線を、近い図形に直す。直せなければ null。
 * yUp：y が上向きの座標（PDF の座標）。ハートの上下に使う
 */
export function recognize(points, {yUp = false} = {}) {
  const pts = points.map((p) => [p[0], p[1]]);
  if (pts.length < 3) return null;
  const b = bounds(pts);
  const size = Math.hypot(b.w, b.h);
  if (size < 4) return null;
  const length = pathLength(pts);
  const step = Math.max(0.6, size / 200);
  const chord = dist(pts[0], pts.at(-1));
  const closed = chord < Math.max(size * 0.22, length * 0.08) && length > size * 1.6;

  if (!closed) {
    const v = corners(pts, size * 0.06);
    // 直線：ほとんど曲がっていない
    const bend = Math.max(...pts.map((p) => segDist(p, pts[0], pts.at(-1))));
    if (bend < chord * 0.07) {
      // ほぼ水平・垂直（4° 以内）なら、真ん中を止めて水平・垂直にそろえる
      const [a, z] = [pts[0], pts.at(-1)];
      const ang = Math.atan2(z[1] - a[1], z[0] - a[0]);
      const q = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2);
      if (Math.abs(ang - q) > (4 * Math.PI) / 180) return {kind: 'line', points: densify([a, z], step)};
      const m = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2],
        h = chord / 2;
      const end = (sgn) => [m[0] + sgn * h * Math.cos(q), m[1] + sgn * h * Math.sin(q)];
      return {kind: 'line', points: densify([end(-1), end(1)], step)};
    }
    // 矢印：まっすぐな軸を書いてから、先で矢じりを書いた（先へ戻って反対側も）
    if (v.length >= 3 && v.length <= 6) {
      const shaft = dist(v[0], v[1]);
      const tip = v[1];
      const rest = v.slice(2);
      if (
        shaft > size * 0.55 &&
        rest.every((p) => dist(p, tip) < shaft * 0.45) &&
        rest.some((p) => dist(p, tip) > shaft * 0.1)
      ) {
        const heads = rest.filter((p) => dist(p, tip) > shaft * 0.15);
        const len = heads.reduce((s, p) => s + dist(p, tip), 0) / Math.max(1, heads.length) || shaft * 0.25;
        const dir = Math.atan2(tip[1] - v[0][1], tip[0] - v[0][0]);
        const wing = (sgn) => [
          tip[0] - len * Math.cos(dir + (sgn * Math.PI) / 6),
          tip[1] - len * Math.sin(dir + (sgn * Math.PI) / 6)
        ];
        return {kind: 'arrow', points: densify([v[0], tip, wing(1), tip, wing(-1)], step)};
      }
    }
    // 折れ線（くの字・ジグザグ）：角の間がどれもまっすぐ
    if (v.length >= 3 && v.length <= 7) {
      // 角がはっきり折れている（150° より鋭い）ものだけ。ゆるい曲線は直さない
      const sharp = v.slice(1, -1).every((p, i) => angleAt(v[i], p, v[i + 2]) < 150);
      if (sharp && straightSides(pts, v)) return {kind: 'polyline', points: densify(v, step)};
    }
    return null;
  }

  // 閉じた形：候補を当てはめ、いちばん近いもの
  const candidates = [];
  const el = fitEllipse(resample(pts, 96));
  candidates.push({...el, cost: 1});
  const v = closedCorners(pts, size * 0.05);
  // 角の間がまっすぐなときだけ多角形（楕円を角の多い多角形と取り違えない）
  if (v.length >= 3 && v.length <= 8 && straightSides(v.ring, [...v, v[0]], 0.045)) {
    const q = v.length === 4 ? tidyQuad(v) : null;
    const names = {3: 'triangle', 5: 'pentagon', 6: 'hexagon', 7: 'heptagon', 8: 'octagon'};
    const poly = q ? q.poly : v;
    // 角の多い多角形ほど丸に近づくので、少しずつ選びにくくする
    const cost = {3: 0.85, 4: 0.85, 5: 0.95, 6: 1, 7: 1.1, 8: 1.15}[v.length];
    candidates.push({kind: q ? q.kind : names[v.length], points: close(poly), cost});
  }
  const star = fitStar(v);
  if (star) candidates.push({kind: 'star', points: close(star.poly), cost: 0.9});
  candidates.push({kind: 'heart', points: heartIn(b, yUp), cost: 1.05});
  let best = null;
  for (const c of candidates) {
    c.score = gap(pts, c.points) * c.cost;
    if (!best || c.score < best.score) best = c;
  }
  if (!best || best.score > size * 0.05) return null;
  const pointsOut =
    best.kind === 'circle' || best.kind === 'ellipse' || best.kind === 'heart'
      ? best.points
      : densify(best.points, step);
  return {kind: best.kind, points: pointsOut};
}
