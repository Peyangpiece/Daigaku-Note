// 手書きの図形を直す（shared/shape.js）：手のゆれを足した線から、形を見分けられるか
import test from 'node:test';
import assert from 'node:assert/strict';
import {recognize} from '../src/shared/shape.js';

// 決まったゆれ（毎回同じ）
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const wobble = (pts, amp) => pts.map(([x, y]) => [x + rand() * amp, y + rand() * amp, 0.5]);
const along = (poly, n) => {
  const out = [];
  for (let i = 1; i < poly.length; i++)
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push([
        poly[i - 1][0] + (poly[i][0] - poly[i - 1][0]) * t,
        poly[i - 1][1] + (poly[i][1] - poly[i - 1][1]) * t
      ]);
    }
  out.push(poly.at(-1));
  return out;
};
const ring = (f, n = 80, overshoot = 0.04) =>
  Array.from({length: n + Math.round(n * overshoot)}, (_, k) => f((Math.PI * 2 * k) / n));
const kindOf = (pts, opts) => recognize(wobble(pts, 1.2), opts)?.kind ?? null;

test('直線・折れ線・矢印', () => {
  assert.equal(
    kindOf(
      along(
        [
          [0, 0],
          [200, 40]
        ],
        60
      )
    ),
    'line'
  );
  assert.equal(
    kindOf(
      along(
        [
          [0, 0],
          [100, 80],
          [200, 0]
        ],
        40
      )
    ),
    'polyline'
  );
  assert.equal(
    kindOf(
      along(
        [
          [0, 100],
          [200, 100],
          [170, 80],
          [200, 100],
          [170, 120]
        ],
        30
      )
    ),
    'arrow'
  );
  // ゆるい曲線は直さない
  assert.equal(kindOf(Array.from({length: 60}, (_, i) => [i * 4, Math.sin(i / 9) * 40])), null);
});

test('円・楕円', () => {
  assert.equal(kindOf(ring((t) => [100 + 60 * Math.cos(t), 100 + 60 * Math.sin(t)])), 'circle');
  assert.equal(kindOf(ring((t) => [100 + 100 * Math.cos(t), 100 + 45 * Math.sin(t)])), 'ellipse');
  const c = recognize(ring((t) => [100 + 60 * Math.cos(t), 100 + 58 * Math.sin(t)]));
  const cx = c.points.slice(1).reduce((a, p) => a + p[0], 0) / (c.points.length - 1),
    cy = c.points.slice(1).reduce((a, p) => a + p[1], 0) / (c.points.length - 1);
  const r = c.points.map(([x, y]) => Math.hypot(x - cx, y - cy));
  assert.ok(Math.max(...r) - Math.min(...r) < 0.01, '円は半径がそろう');
});

test('三角形・四角形・多角形・星・ハート', () => {
  assert.equal(
    kindOf(
      along(
        [
          [0, 0],
          [200, 0],
          [100, 170],
          [0, 0]
        ],
        40
      )
    ),
    'triangle'
  );
  assert.equal(
    kindOf(
      along(
        [
          [0, 0],
          [240, 0],
          [240, 120],
          [0, 120],
          [0, 0]
        ],
        40
      )
    ),
    'rectangle'
  );
  assert.equal(
    kindOf(
      along(
        [
          [0, 0],
          [150, 0],
          [150, 150],
          [0, 150],
          [0, 0]
        ],
        40
      )
    ),
    'square'
  );
  const regular = (n, r, a0 = -Math.PI / 2) =>
    Array.from({length: n + 1}, (_, k) => [
      150 + r * Math.cos(a0 + (Math.PI * 2 * k) / n),
      150 + r * Math.sin(a0 + (Math.PI * 2 * k) / n)
    ]);
  assert.equal(kindOf(along(regular(5, 100), 30)), 'pentagon');
  assert.equal(kindOf(along(regular(6, 100), 30)), 'hexagon');
  const star = Array.from({length: 11}, (_, k) => {
    const r = k % 2 ? 40 : 100;
    const a = -Math.PI / 2 + (Math.PI * k) / 5;
    return [150 + r * Math.cos(a), 150 + r * Math.sin(a)];
  });
  assert.equal(kindOf(along(star, 20)), 'star');
  // ハート（y が下向きの画面の座標で書いた形）
  const heart = ring((t) => [
    150 + 6 * 16 * Math.sin(t) ** 3,
    150 - 6 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))
  ]);
  assert.equal(kindOf(heart), 'heart');
});

test('長方形は辺を水平・垂直にそろえ、閉じた形は始めの点に戻る', () => {
  const r = recognize(
    wobble(
      along(
        [
          [0, 0],
          [240, 3],
          [238, 122],
          [-2, 120],
          [0, 0]
        ],
        40
      ),
      1
    )
  );
  assert.equal(r.kind, 'rectangle');
  const xs = r.points.map((p) => p[0]),
    ys = r.points.map((p) => p[1]);
  const left = Math.min(...xs);
  assert.ok(r.points.filter((p) => Math.abs(p[0] - left) < 0.01).length > 10, '左の辺がまっすぐ縦');
  assert.ok(Math.max(...ys) - Math.min(...ys) > 100);
  assert.deepEqual(r.points[0], r.points.at(-1));
});

test('ほぼ水平な線は水平にそろえる', () => {
  const r = recognize(
    wobble(
      along(
        [
          [0, 0],
          [200, 6]
        ],
        60
      ),
      0.8
    )
  );
  assert.equal(r.kind, 'line');
  assert.ok(Math.abs(r.points[0][1] - r.points.at(-1)[1]) < 1e-9);
});
