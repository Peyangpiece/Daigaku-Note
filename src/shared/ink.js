// ボールペンの線（SPEC §9.8）。なぞった点（座標と筆圧）から、線の輪郭（塗りつぶす多角形）を作る。副作用なし。
// 画面（レンダラ）と PDF への書き出し（メイン）で同じ形を使い、見たとおりの線が PDF に残るようにする。
// 書き味：筆圧で太さが少し変わり、書き始めと書き終わりは細くなる（紙のボールペンのように）。
//   筆圧の取れない指・マウスでは、速く動かすほど少し細くする（筆圧の代わり）
// 座標は PDF のユーザー空間（左下原点、pt）。点は [x, y, 筆圧(0〜1)]

export const POINTS_MAX = 5000; // 1 本の線の点の数の上限（それ以上は線を分ける）
export const WIDTH_MIN = 0.2;
export const WIDTH_MAX = 12;

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
// 線のパスで捨てる輪郭の出入り（線の太さに対する割合）。丸い端の点（16 分の 1 周の弧のふくらみは太さの 1% ほど）は残る大きさ
const PATH_TOL = 0.006;
const round2 = (v) => Math.round(v * 100) / 100;

/** 点の並びを本文（DB の body）に入れる文字列にする。0.01pt・筆圧 0.01 の細かさ */
export function encodePoints(points) {
  return JSON.stringify(points.flatMap(([x, y, p]) => [round2(x), round2(y), round2(p)]));
}

/** 本文から点の並びを取り出す。形が不正なら null */
export function decodePoints(body) {
  let flat;
  try {
    flat = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(flat) || !flat.length || flat.length % 3 || flat.length / 3 > POINTS_MAX) return null;
  if (!flat.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const out = [];
  for (let i = 0; i < flat.length; i += 3) out.push([flat[i], flat[i + 1], Math.min(1, Math.max(0, flat[i + 2]))]);
  return out;
}

/** 点を囲む四角（線の太さの半分だけ広げる） */
export function boundsOf(points, width = 0) {
  const r = width / 2;
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x = Math.min(...xs) - r,
    y = Math.min(...ys) - r;
  return {x, y, w: Math.max(...xs) + r - x, h: Math.max(...ys) + r - y};
}

/**
 * 線の輪郭。points は間引き・なめらかにしたあとの点（capture の結果）。
 * size は線の太さ（筆圧 0.5 のとき）、thinning は筆圧で太さが変わる強さ（0〜1）。
 * 戻り値は輪郭の点 [[x, y], …]（左側を行き、終わりを丸く回って、右側を戻る）
 */
export function strokeOutline(
  points,
  {size = 1, thinning = 0.35, taperStart = 0, taperEnd = 0, sweet = 0, grain = 0, from = 0, tail = true} = {}
) {
  if (!points.length) return [];
  // 筆圧での細り方は、太さの半分の 45% まで（弱く書いても線が消えない。v0.16.29。前の版の線〔thinning 0.35〕は 65% までなので変わらない）
  const radius = (p) => Math.max(size * 0.08, (size / 2) * Math.max(0.45, 1 + thinning * (p - 0.5) * 2));
  // 長さ（書き始め・書き終わりを細くするのに使う）。from：線の途中から描くとき（書いている間の区切り。createDraft）は、
  // 線の始まりからこの点までの長さ。tail: false なら書き終わりを細くしない（まだ続く線の途中の区切り）
  const along = [from];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + dist(points[i - 1], points[i]));
  const total = along.at(-1) - from;
  // 押しただけ（点）：丸
  if (points.length === 1 || (total < size * 0.3 && !from)) return circle(points[0], radius(points[0][2]));
  const ease = (t) => 1 - (1 - t) * (1 - t);
  // スイートスポット（sweet。v0.16.24）：ペン先の当たりのよい向き（縦の線）から外れるほど細くなる。
  // 縦の成分で決めるので、上下を返した座標（メモの手書き・書き出し）でも同じ形。前後の点の向きをならして、急に変わらない
  const upright = points.map((_, i) => {
    const a = points[Math.max(0, i - 2)],
      b = points[Math.min(points.length - 1, i + 2)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return len ? Math.abs(b[1] - a[1]) / len : 1;
  });
  // 紙をとらえる細かな手ごたえ（grain。v0.16.24）：線の長さに沿って決まった小さな太さのゆらぎ（毎回同じ形）
  const texture = (t) => (Math.sin(t * 1.7) + Math.sin(t * 4.3 + 1.3) * 0.6) / 1.6;
  const rs = points.map((pt, i) => {
    let r = radius(pt[2]);
    if (taperStart > 0) r *= 0.35 + 0.65 * ease(Math.min(1, along[i] / taperStart));
    if (taperEnd > 0 && tail) r *= 0.35 + 0.65 * ease(Math.min(1, (along.at(-1) - along[i]) / taperEnd));
    if (sweet > 0) r *= 1 - sweet * (1 - upright[i]);
    if (grain > 0) r *= 1 + grain * texture(along[i] / Math.max(0.2, size));
    return sweet > 0 || grain > 0 ? Math.max(size * 0.08, r) : r; // 前の版の線の形は変えない
  });
  const left = [],
    right = [];
  for (let i = 0; i < points.length; i++) {
    // 向き：前後の点を結ぶ向き（端では隣の点との向き）
    const a = points[Math.max(0, i - 1)],
      b = points[Math.min(points.length - 1, i + 1)];
    let dx = b[0] - a[0],
      dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (!len) continue;
    dx /= len;
    dy /= len;
    const [x, y] = points[i];
    left.push([x - dy * rs[i], y + dx * rs[i]]);
    right.push([x + dy * rs[i], y - dx * rs[i]]);
  }
  if (!left.length) return circle(points[0], rs[0]);
  // 書き終わり・書き始めを丸くする（半円）
  const end = cap(points.at(-1), left.at(-1), rs.at(-1));
  const start = cap(points[0], right[0], rs[0]);
  return [...left, ...end, ...right.reverse(), ...start];
}

/** 点の並びを、tol より小さい出入りの点を捨てて減らす（Ramer–Douglas–Peucker。両端は残す）。arr をその場で書き換える */
function simplify(arr, tol) {
  if (arr.length < 3 || !(tol > 0)) return;
  const keep = new Uint8Array(arr.length);
  keep[0] = keep[arr.length - 1] = 1;
  const stack = [[0, arr.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ax, ay] = arr[i],
      [bx, by] = arr[j];
    const dx = bx - ax,
      dy = by - ay;
    const len = Math.hypot(dx, dy);
    let far = -1,
      best = tol;
    for (let k = i + 1; k < j; k++) {
      const [px, py] = arr[k];
      const d = len ? Math.abs((px - ax) * dy - (py - ay) * dx) / len : Math.hypot(px - ax, py - ay);
      if (d > best) {
        best = d;
        far = k;
      }
    }
    if (far < 0) continue;
    keep[far] = 1;
    stack.push([i, far], [far, j]);
  }
  let n = 0;
  for (let k = 0; k < arr.length; k++) if (keep[k]) arr[n++] = arr[k];
  arr.length = n;
}

/** 中心 c のまわりを、from から反対側まで（線の進む向きの側を通って）半円で回る点 */
function cap(c, from, r) {
  const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
  const out = [];
  const steps = 8;
  for (let k = 1; k < steps; k++) {
    const a = a0 - (Math.PI * k) / steps;
    out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
  }
  return out;
}

function circle(c, r) {
  const out = [];
  for (let k = 0; k < 16; k++) {
    const a = (Math.PI * 2 * k) / 16;
    out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
  }
  return out;
}

/**
 * 輪郭を SVG のパスにする（点の中点を通る 2 次曲線で、角を立てない）。
 * flipY：PDF へ書き出すとき（pdf-lib の drawSvgPath は y が下向きなので、上下を返す）。
 * tol（v0.38.4）：tol より小さい出入りの輪郭の点は捨てる（見た目は変わらない）。点はペンの細かい動きの数だけあり、
 * 線が多いページは拡大・スクロールのたびの描き直しが重かった
 */
export function outlinePath(outline, {flipY = false, tol = 0} = {}) {
  if (tol > 0 && outline.length > 3) {
    outline = outline.slice();
    simplify(outline, tol);
  }
  if (outline.length < 3) return '';
  const f = (v) => String(Math.round(v * 100) / 100);
  const y = (v) => (flipY ? -v : v);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const first = mid(outline[0], outline[1]);
  let d = `M${f(first[0])},${f(y(first[1]))}`;
  for (let i = 1; i <= outline.length; i++) {
    const p = outline[i % outline.length];
    const m = mid(p, outline[(i + 1) % outline.length]);
    d += `Q${f(p[0])},${f(y(p[1]))} ${f(m[0])},${f(y(m[1]))}`;
  }
  return `${d}Z`;
}

/**
 * 書き味（feel。v0.16.22）：ペンの型番ごとの線の性格。線の style に入れて保存し、画面と PDF で同じ形に描く。
 * th：筆圧で太さが変わる強さ（0〜0.9）、ts・te：書き始め・書き終わりを細くする長さ（線の太さの何倍か。0〜5）、
 * st：手ぶれ補正（なめらかにする強さ。0〜0.8。書くときだけ使い、保存しない）
 * FEEL_DEFAULT は前の版の線と同じ（feel のない線はこれで描く）
 */
export const FEEL_DEFAULT = {th: 0.35, ts: 1.2, te: 1.5, st: 0.2};
// sw：スイートスポット（当たりのよい向きから外れたときに細くなる割合）、gr：紙をとらえる手ごたえ（太さのゆらぎ）。どちらも 0 なら持たない
const FEEL_RANGE = {th: [0, 0.9], ts: [0, 5], te: [0, 5], st: [0, 0.8], sw: [0, 0.5], gr: [0, 0.3]};
const clampFeel = (k, v) => round2(Math.min(FEEL_RANGE[k][1], Math.max(FEEL_RANGE[k][0], v)));
/** 書き味を決まった範囲に収める（形が違えば null）。保存するもの（th・ts・te と、あれば sw・gr）だけを返す */
export function cleanFeel(f) {
  if (!f || typeof f !== 'object') return null;
  const out = {};
  for (const k of ['th', 'ts', 'te']) {
    const v = Number(f[k]);
    if (!Number.isFinite(v)) return null;
    out[k] = clampFeel(k, v);
  }
  for (const k of ['sw', 'gr']) {
    const v = Number(f[k]);
    if (Number.isFinite(v) && clampFeel(k, v) > 0) out[k] = clampFeel(k, v);
  }
  return out;
}
/** 保存した線の書き味（style.feel・メモの線の f） */
export const feelOf = (style) => cleanFeel(style?.feel ?? style?.f);
/**
 * ブラウザが送る「押していない合成の動き」か（ページの並びが変わった・スクロールしたあとの、マウスの位置だけを知らせる動き）。
 * 種類はマウス・ボタンは押していない・移動量は 0。ペン・指の動きや、本当に動かしたマウスは当てはまらない（v0.16.29。
 * v0.16.28 は buttons が 0 の動きをすべて捨てていたため、そう知らせる機器では書いている間の点が落ちて線が途切れた）
 */
export const syntheticMove = (e) => e.pointerType === 'mouse' && e.buttons === 0 && !e.movementX && !e.movementY;
/**
 * 書くときの手ぶれ補正：指・マウスは書き味の st の半分に 0.15 を足す（v0.16.28）。
 * ペン先は補正しない（v0.38.2）：ペンの動きは細かく正確なので、補正すると書いた形（角・はね・止め）が丸まり、
 * 書いている途中の線（アプリ・低遅延のキャンバスが、補正せずに描く）と離したあとの線の位置もずれた
 */
export const streamlineOf = (feel, pointerType) =>
  pointerType === 'pen' ? 0 : Math.min(0.4, (feel?.st ?? FEEL_DEFAULT.st) * 0.5 + 0.15);
/**
 * ペン先で筆圧を使って書く線の書き味（v0.38.2）：書き終わりを細くしない（te: 0）。
 * 書き終わりの細りは離したときに初めて付くので、書いている途中の線と、離したあとの線の形が変わって見えた。
 * 筆圧の取れるペンは、抜くときに筆圧が下がって自然に細くなる。保存する書き味に te: 0 を入れるので、前の線の形は変わらない
 */
export const liveFeel = (feel) => {
  const f = cleanFeel(feel) ?? {th: FEEL_DEFAULT.th, ts: FEEL_DEFAULT.ts, te: FEEL_DEFAULT.te};
  return {...f, te: 0};
};

/**
 * 書き味の設定（太さの変わり方）。pressure は 3 とおり：
 * true（筆圧の取れる道具：ペンタブ・スタイラス）・false（指・マウス：速さで太さを変える）・
 * 'even'（筆圧を使わないペン：どこも同じ太さ。書き始め・書き終わりも細くしない）。feel はペンの書き味（なければ前の版と同じ）
 */
export function strokeOptions(width, {pressure = true, feel = null} = {}) {
  if (pressure === 'even') return {size: width, thinning: 0, taperStart: 0, taperEnd: 0};
  const g = cleanFeel(feel) ?? FEEL_DEFAULT;
  // 書き味は、筆圧の効き・入り・抜きを書き味のない線（FEEL_DEFAULT）より強くしない（v0.16.29）。強いと、短い線（字の画）や
  // 軽く書いた所が細くなりすぎて途切れて見え、書いている先が細いまま遅れて見えたため
  const f = {...g, th: Math.min(g.th, 0.45), ts: Math.min(g.ts, FEEL_DEFAULT.ts), te: Math.min(g.te, FEEL_DEFAULT.te)};
  // 指・マウス：筆圧の代わりに速さで変えるので、筆圧の効きは弱め、入り・抜きは長め（前の版の 0.25・2 倍・3 倍と同じ割合）
  const extra = {sweet: f.sw ?? 0, grain: f.gr ?? 0};
  return pressure
    ? {size: width, thinning: f.th, taperStart: width * f.ts, taperEnd: width * f.te, ...extra}
    : {
        size: width,
        thinning: f.th * (0.25 / 0.35),
        taperStart: width * f.ts * (2 / 1.2),
        taperEnd: width * f.te * 2,
        ...extra
      };
}

/** 保存した線の書き味（style.pressure）→ strokePath の pressure。'even'（筆圧なし）・false（筆圧の取れない道具）・true */
export const inkMode = (style) => (style?.pressure === 'even' ? 'even' : style?.pressure !== false);
/** 書くときの書き味：筆圧を使わないペン（item.even）は 'even'、そうでなければペン先で筆圧が取れるか */
export const drawMode = (item, pointerType) => (item?.even ? 'even' : pointerType === 'pen');
/** 線の style に入れる書き味（true は入れない。前の版と同じ形） */
export const modeStyle = (mode) => (mode === true ? {} : {pressure: mode});
/** 線の style に入れるペンの書き味（feel）。筆圧なしの線（even）は太さが変わらないので入れない。key はメモの線では f */
export const feelStyle = (feel, mode, key = 'feel') => {
  const f = mode === 'even' ? null : cleanFeel(feel);
  return f ? {[key]: f} : {};
};

/** 線のパス（SVG）。points・幅・筆圧が取れたか・書き味から一度に作る */
export function strokePath(points, width, {pressure = true, flipY = false, feel = null} = {}) {
  return outlinePath(strokeOutline(points, strokeOptions(width, {pressure, feel})), {flipY, tol: width * PATH_TOL});
}

/**
 * 書いている間の線（下書き。v0.16.27）：重くならないよう、線を「もう変わらない区切り」と「書いている先（尾）」に分ける。
 * 書き終わりを細くする範囲（taperEnd）より前の点は、もう太さが変わらないので、区切ってパスを固め、以後は描き直さない。
 * 毎回描き直すのは尾だけなので、長い線でも 1 回の手間が増えない。固めた区切りと尾は 2 点重ね、丸い端で継ぎ目を隠す。
 * update(points, extra) → {frozen: [新しく固めたパス…], live: 尾のパス}。extra は尾の先に足す点（今の指・ペンの位置や予測。保存しない）
 */
export function createDraft(width, {pressure = true, feel = null, chunk = 48, hold = 0} = {}) {
  const opts = strokeOptions(width, {pressure, feel});
  // この長さより前の点は、もう太さが変わらない。hold：点のぶれ取り（capture の smooth）が決め直す長さ。その中は固めない
  const margin = Math.max((opts.taperEnd || 0) + width * 2, hold);
  const along = [0];
  let start = 0; // 尾の始まり（点の番号）
  return {
    update(points, extra = []) {
      for (let i = along.length; i < points.length; i++) along.push(along[i - 1] + dist(points[i - 1], points[i]));
      const frozen = [];
      const total = along[points.length - 1] ?? 0;
      let j = points.length - 1;
      while (j > start && along[j] > total - margin) j--;
      if (j - start >= chunk) {
        const s = Math.max(0, start - 2);
        frozen.push(
          outlinePath(strokeOutline(points.slice(s, j + 1), {...opts, from: along[s], tail: false}), {
            tol: width * PATH_TOL
          })
        );
        start = j - 1;
      }
      const s = Math.max(0, start - 2);
      // 書いている先は細くしない（書き終わりの細りは離したあとに付く）。先が細いまま遅れて見えないように（v0.16.29）
      const live = outlinePath(
        strokeOutline([...points.slice(s), ...extra], {...opts, from: along[s] ?? 0, tail: false}),
        {tol: width * PATH_TOL}
      );
      return {frozen, live};
    }
  };
}

/**
 * ペン先の点のぶれを取る幅（v0.38.3）。gap は capture の minGap（画面の 0.3px にあたる長さ）なので、その何倍かで画面の px にそろう。
 * iPad の画面（WebKit）はペンの位置を 1px 単位にまるめて渡すので、補正をしないと斜めの線のふちが階段のように波打ち、
 * にじんだように見えた。指・マウスは streamline で補正するので使わない
 */
export const smoothOf = (pointerType, gap) => (pointerType === 'pen' ? gap * (4 / 0.3) : 0);

/**
 * なぞる点を受け取り、間引きとなめらかにする（手ぶれを抑える）。
 * 画面の点を PDF の点に直してから渡す。minGap より近い点は捨て、streamline の割合だけ前の点に寄せる。
 * smooth（v0.38.3）：前後の点を、線に沿った長さで重みをつけて平均する（ガウス。幅 smooth が標準偏差の 2 倍。画面の 4px）。
 * 前後を同じだけ見るので、streamline と違って線が遅れず、形も後ろへずれない。いちばん新しい点（ペン先）と書き始めの点は
 * 動かさない（両端に近いほど見る幅を狭める）。points の終わりの幅 smooth の中の点は、点が増えると決め直す
 */
export function createCapture({minGap = 0.2, streamline = 0.35, smooth = 0} = {}) {
  const points = [];
  const raw = []; // smooth のとき：なめらかにする前の点
  const along = []; // smooth のとき：書き始めから各点までの長さ
  let last = null;
  const settle = () => {
    const n = raw.length - 1;
    const total = along[n];
    for (let i = n; i >= 0 && total - along[i] < smooth * 1.01; i--) {
      const h = Math.min(smooth, along[i], total - along[i]);
      if (h <= 0) {
        points[i] = raw[i];
        continue;
      }
      const k = 2 / (h * h); // 標準偏差 h/2 のガウス
      let sx = 0,
        sy = 0,
        sp = 0,
        sw = 0;
      for (let j = i; j >= 0 && along[i] - along[j] <= h; j--) {
        const w = Math.exp(-k * (along[i] - along[j]) ** 2);
        sx += raw[j][0] * w;
        sy += raw[j][1] * w;
        sp += raw[j][2] * w;
        sw += w;
      }
      for (let j = i + 1; j <= n && along[j] - along[i] <= h; j++) {
        const w = Math.exp(-k * (along[j] - along[i]) ** 2);
        sx += raw[j][0] * w;
        sy += raw[j][1] * w;
        sp += raw[j][2] * w;
        sw += w;
      }
      points[i] = [sx / sw, sy / sw, sp / sw];
    }
  };
  const push = (pt) => {
    if (!smooth) return void points.push(pt);
    along.push(raw.length ? along[along.length - 1] + dist(raw[raw.length - 1], pt) : 0);
    raw.push(pt);
    points.push(pt);
    settle();
  };
  return {
    points,
    add(x, y, p) {
      if (!last) {
        last = [x, y, p];
        push(last);
        return true;
      }
      const t = 1 - streamline;
      const next = [last[0] + (x - last[0]) * t, last[1] + (y - last[1]) * t, last[2] + (p - last[2]) * t];
      if (dist(last, next) < minGap) return false;
      last = next;
      push(next);
      return points.length < POINTS_MAX;
    },
    /** 離したところ：なめらかにして遅れた分、最後の点を指の位置まで届かせる */
    finish(x, y, p) {
      if (last && dist(last, [x, y]) >= minGap * 0.5 && points.length < POINTS_MAX)
        push([x, y, last[2] * 0.5 + p * 0.5]);
      return points;
    }
  };
}

/**
 * 筆圧の取れない道具（マウス・指）で、動く速さから筆圧の代わりを作る。速いほど細く（0.3〜0.6）。
 * speed は 1 ミリ秒あたりの pt。prev は直前の値（急に変わらないよう寄せる）
 */
export function speedPressure(prev, speed) {
  const target = 0.6 - 0.3 * Math.min(1, speed / 1.2);
  return prev + (target - prev) * 0.25;
}

/** 点 (x, y) から線分 a-b までの距離 */
export function segmentDistance(x, y, a, b) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
  return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
}

/** 消しゴム：点 (x, y) を中心に半径 r の円が線に触れるか（線の太さの半分も含める） */
export function touchesStroke(points, width, x, y, r) {
  const reach = r + width / 2;
  if (points.length === 1) return Math.hypot(x - points[0][0], y - points[0][1]) <= reach;
  for (let i = 1; i < points.length; i++) if (segmentDistance(x, y, points[i - 1], points[i]) <= reach) return true;
  return false;
}
