// 拡大したとき、見えている所だけを画面の細かさで描く範囲（viewer/seen-box.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import {covers, seenBox} from '../src/renderer/views/viewer/seen-box.js';

const WIN = {width: 810, height: 1080}; // iPad（第 8 世代）の縦
const LIMIT = 8 * 1024 * 1024;

test('A4 を 3 倍にしても、見えている所は画面の細かさ（2 倍）で、画素の上限に収まる', () => {
  const page = {left: -700, top: -1200, width: 2382, height: 3369};
  const b = seenBox(page, WIN, 2, LIMIT);
  assert.equal(b.r, 2);
  assert.ok(b.w * b.h <= LIMIT * 1.01);
  assert.deepEqual(b.seen, {x: 1400, y: 2400, w: 1620, h: 2160});
  assert.ok(covers(b, b.seen));
  assert.ok(b.x < b.seen.x && b.y < b.seen.y); // まわりに余白がある
});

test('ページの外へははみ出さない。見えていなければ null', () => {
  const b = seenBox({left: 100, top: 500, width: 600, height: 800}, WIN, 2, LIMIT);
  assert.deepEqual([b.x, b.y, b.w, b.h], [0, 0, 1200, 1600]);
  assert.equal(seenBox({left: 0, top: 1100, width: 600, height: 800}, WIN, 2, LIMIT), null);
  assert.equal(seenBox({left: 0, top: -900, width: 600, height: 800}, WIN, 2, LIMIT), null);
});

test('余白を入れると上限を超えるときは余白を減らし、それでも超えるときだけ細かさを下げる', () => {
  const page = {left: -1000, top: -1000, width: 5000, height: 5000};
  const tight = seenBox(page, WIN, 2, 810 * 1080 * 4);
  assert.equal(tight.r, 2);
  assert.deepEqual([tight.w, tight.h], [1620, 2160]);
  const low = seenBox(page, WIN, 2, 810 * 1080);
  assert.ok(Math.abs(low.r - 1) < 1e-9);
});

test('少し動かしただけなら描き直さなくてよく、余白を越えたら描き直す', () => {
  const at = (top) => seenBox({left: -700, top, width: 2382, height: 3369}, WIN, 2, LIMIT);
  const b = at(-1200);
  assert.ok(covers(b, at(-1250).seen));
  assert.ok(!covers(b, at(-2000).seen));
});
