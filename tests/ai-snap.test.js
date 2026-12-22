// AI ペンの囲みを、囲んだ物にぴったり合わせる（shared/ai-snap.js。v0.45.3）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findBlobs,
  fitRunToGaps,
  glyphBoxes,
  glyphText,
  inkCells,
  lerpPath,
  lookArea,
  morphPair,
  snapMark
} from '../src/shared/ai-snap.js';

const VT = [1, 0, 0, 1, 0, 0]; // 試しやすいよう、PDF の座標をそのままページの px にする
/** 横書きの 1 行（字の幅 10px・高さ 10px。baseline は基準線の y） */
const line = (str, x, baseline) => ({str, transform: [10, 0, 0, 10, x, baseline], width: [...str].length * 10});
const ring = (left, top, right, bottom, n = 24) => {
  const cx = (left + right) / 2,
    cy = (top + bottom) / 2,
    rx = (right - left) / 2,
    ry = (bottom - top) / 2;
  return Array.from({length: n + 1}, (_, i) => [
    cx + rx * Math.cos((i / n) * 2 * Math.PI),
    cy + ry * Math.sin((i / n) * 2 * Math.PI)
  ]);
};

test('英語：単語の一部を囲んでも、単語ごとに合わせる（ほかの単語は取らない）', () => {
  const items = [line('Hello world', 0, 100)];
  const glyphs = glyphBoxes(items, VT, 1);
  // 「Hel」のあたり（x 0〜30）だけを囲む
  const snap = snapMark({kind: 'circle', pts: ring(-2, 85, 32, 105), glyphs, lineH: 10, pad: 0});
  assert.equal(glyphText(glyphs, snap.glyphs), 'Hello');
  assert.equal(snap.region.left, 0);
  assert.equal(snap.region.right, 50); // 「Hello」の 5 字
  assert.ok(snap.region.top < 92 && snap.region.bottom > 100);
});

test('日本語：字ごとに取り、行の 8 割以上を囲んだら行ごとに広げる', () => {
  const items = [line('光合成の仕組み', 0, 100), line('次の行', 0, 130)];
  const glyphs = glyphBoxes(items, VT, 1);
  const part = snapMark({kind: 'circle', pts: ring(-2, 85, 32, 105), glyphs, lineH: 10, pad: 0});
  assert.equal(glyphText(glyphs, part.glyphs), '光合成');
  const most = snapMark({kind: 'circle', pts: ring(-2, 85, 62, 105), glyphs, lineH: 10, pad: 0});
  assert.equal(glyphText(glyphs, most.glyphs), '光合成の仕組み'); // 7 字のうち 6 字 → 行ごと
  assert.equal(most.region.right, 70);
  // 2 行にかけて囲むと、行の間で改行
  const both = snapMark({kind: 'circle', pts: ring(-15, 78, 85, 142), glyphs, lineH: 10, pad: 0});
  assert.equal(glyphText(glyphs, both.glyphs), '光合成の仕組み\n次の行');
});

test('下線：線のすぐ上の行の、線の幅にかかる字に合わせる（下の行・離れた字は取らない）', () => {
  const items = [line('上の行の字', 0, 80), line('線の上の字です', 0, 100), line('下の行', 0, 130)];
  const glyphs = glyphBoxes(items, VT, 1);
  const pts = [
    [18, 104],
    [40, 105],
    [52, 104]
  ];
  const snap = snapMark({kind: 'line', pts, glyphs, lineH: 10, pad: 0});
  assert.equal(glyphText(glyphs, snap.glyphs), '上の字'); // 2〜4 字目（x 20〜50）
});

/** cols × rows の升目に、四角い「図」を置く */
function gridWith(rects, cols = 50, rows = 50, cell = 2, left = 0, top = 0) {
  const cells = new Uint8Array(cols * rows);
  for (const [x0, y0, x1, y1] of rects)
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cells[y * cols + x] = 1;
  return {cols, rows, cells, left, top, cell};
}

test('図：半分以上を囲んだかたまりは、はみ出た所も含めて丸ごと取る。少ししか囲んでいないものは取らない', () => {
  // 図 A（升 10〜19 → px 20〜40）、図 B（升 30〜39 → px 60〜80）
  const grid = gridWith([
    [10, 10, 19, 19],
    [30, 30, 39, 39]
  ]);
  // A の 7 割くらいと、B の角だけを囲む
  const pts = [
    [20, 20],
    [35, 20],
    [35, 40],
    [20, 40]
  ];
  pts.push(pts[0]);
  const snap = snapMark({kind: 'circle', pts, grid, pad: 0});
  assert.deepEqual(snap.region, {left: 20, top: 20, right: 40, bottom: 40});
  assert.equal(snap.blobs, 1);
  // 何もない所を囲むと、合わせない
  assert.equal(snapMark({kind: 'circle', pts: ring(85, 5, 98, 15), grid, pad: 0}), null);
});

test('図：近い線は 1 つの図にまとめる。PDF の字の所は図として数えない', () => {
  const grid = gridWith([
    [10, 10, 12, 20],
    [14, 10, 16, 20] // 1 升あけて隣（同じ図）
  ]);
  assert.equal(findBlobs(grid).length, 1);
  assert.equal(findBlobs(grid, 0).length, 2);
  // 字（x 20〜40・y 20〜42 くらい）と重なる所は、字で取る
  const glyphs = glyphBoxes([line('ab', 20, 40)], VT, 1);
  const snap = snapMark({kind: 'circle', pts: ring(15, 15, 45, 45), glyphs, grid, pad: 0, lineH: 10});
  assert.equal(glyphText(glyphs, snap.glyphs), 'ab');
});

test('画素の升目：地の色（いちばん多い明るさ）と違う所を 1 に。色の付いた地でも合う', () => {
  const px = (rgb, n) => Array.from({length: n}, () => [...rgb, 255]).flat();
  const white = new Uint8ClampedArray([...px([255, 255, 255], 6), ...px([20, 20, 20], 2), ...px([255, 0, 0], 1)]);
  assert.deepEqual([...inkCells(white, 9, 1)], [0, 0, 0, 0, 0, 0, 1, 1, 1]);
  const beige = new Uint8ClampedArray([...px([240, 230, 200], 7), ...px([60, 60, 60], 2)]);
  assert.deepEqual([...inkCells(beige, 9, 1)], [0, 0, 0, 0, 0, 0, 0, 1, 1]);
});

test('調べる所：囲みのまわりを広げ、ページの中に収める。升は長い辺で 200 まで', () => {
  const a = lookArea(ring(100, 100, 300, 200), {w: 320, h: 1000});
  assert.ok(a.left < 100 && a.top < 100 && a.bottom > 200);
  assert.equal(a.right, 320);
  assert.ok((a.right - a.left) / a.cell <= 200.01 && (a.bottom - a.top) / a.cell <= 200.01);
});

test('囲みの形を変える：描いた線と四角を同じ数の点にそろえ、終わりは四角の上に乗る', () => {
  const rect = {left: 10, top: 20, right: 110, bottom: 70};
  const {from, to} = morphPair(ring(0, 0, 130, 90), rect, {n: 64});
  assert.equal(from.length, 64);
  assert.equal(to.length, 64);
  for (const [x, y] of to) assert.ok(x >= 9.99 && x <= 110.01 && y >= 19.99 && y <= 70.01);
  assert.match(lerpPath(from, to, 1), /^M10|^M[\d.]+ [\d.]+L/);
  assert.ok(lerpPath(from, to, 0.5).endsWith('Z'));
});

test('字の端：見積もった端を、絵の中の字のすき間に合わせる（字体の幅の違いで隣の字にかからないように）', () => {
  // 1 升 = 1px。字の絵：x 0〜8（前の単語の終わり）、すき間 9〜11、x 12〜40（囲んだ単語）、すき間 41〜44
  const cols = 50,
    rows = 10;
  const cells = new Uint8Array(cols * rows);
  for (let y = 2; y < 8; y++) {
    for (let x = 0; x <= 8; x++) cells[y * cols + x] = 1;
    for (let x = 12; x <= 40; x++) cells[y * cols + x] = 1;
  }
  const grid = {cols, rows, cells, left: 0, top: 0, cell: 1};
  // 見積もりは左に 4px はみ出し（前の単語の字の中）、右は 2px 足りない
  const r = fitRunToGaps({left: 7, right: 39, top: 0, bottom: 9, step: 8}, grid);
  assert.equal(r.left, 12);
  assert.equal(r.right, 41);
  // すき間が遠ければ、見積もりのまま
  const far = fitRunToGaps({left: 25, right: 30, top: 0, bottom: 9, step: 4}, grid);
  assert.deepEqual([far.left, far.right], [25, 30]);
  // 調べた所の外（升目の外）は、すき間とみなさない
  const out = fitRunToGaps({left: -3, right: 39, top: 0, bottom: 9, step: 8}, grid);
  assert.deepEqual([out.left, out.right], [-3, 41]);
});
