// ペンの横のボタン（shared/pen-button.js）と、筆箱の次・前のペン（shared/stationery.js の nextSlot）
import test from 'node:test';
import assert from 'node:assert/strict';
import {DOUBLE_MS, HOLD_MS, createPenButton} from '../src/shared/pen-button.js';
import {STARTER_SLOTS, nextSlot} from '../src/shared/stationery.js';

/** 時計を手で進めるタイマー */
function clock() {
  let now = 0,
    seq = 0;
  const timers = new Map();
  return {
    setTimer: (fn, ms) => (timers.set(++seq, {fn, at: now + ms}), seq),
    clearTimer: (id) => timers.delete(id),
    tick(ms) {
      now += ms;
      for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= now && timers.delete(id)) t.fn();
    }
  };
}

function setup() {
  const c = clock();
  const got = [];
  const b = createPenButton({
    onNext: () => got.push('next'),
    onPrev: () => got.push('prev'),
    onEraser: () => got.push('eraser'),
    setTimer: c.setTimer,
    clearTimer: c.clearTimer
  });
  return {b, c, got};
}

test('1 回押す：離してから少し待って、次のペン', () => {
  const {b, c, got} = setup();
  b.down();
  c.tick(100);
  b.up();
  c.tick(DOUBLE_MS - 1);
  assert.deepEqual(got, [], '2 回目を待つ');
  c.tick(1);
  assert.deepEqual(got, ['next']);
});

test('2 回続けて押す：前のペン（次のペンは行わない）', () => {
  const {b, c, got} = setup();
  b.down();
  c.tick(80);
  b.up();
  c.tick(150);
  b.down();
  assert.deepEqual(got, ['prev'], '2 回目を押したらすぐ');
  c.tick(HOLD_MS * 2);
  b.up();
  c.tick(DOUBLE_MS * 2);
  assert.deepEqual(got, ['prev'], '2 回目を長く押しても消しゴムにしない・離しても次に行かない');
});

test('長く押す：押しているうちに消しゴム。離しても次のペンにしない', () => {
  const {b, c, got} = setup();
  b.down();
  c.tick(HOLD_MS - 1);
  assert.deepEqual(got, []);
  c.tick(1);
  assert.deepEqual(got, ['eraser']);
  b.up();
  c.tick(DOUBLE_MS * 2);
  assert.deepEqual(got, ['eraser']);
});

test('間をあけて 2 回押す：次・次。押したまま何度届いても 1 回分。閉じたら待っているものを捨てる', () => {
  const {b, c, got} = setup();
  for (let i = 0; i < 2; i++) {
    b.down();
    b.down();
    c.tick(50);
    b.up();
    b.up();
    c.tick(DOUBLE_MS + 10);
  }
  assert.deepEqual(got, ['next', 'next']);
  b.down();
  b.up();
  b.cancel();
  c.tick(HOLD_MS * 2);
  assert.deepEqual(got, ['next', 'next']);
});

test('筆箱の次・前のペン：空いた所は飛ばし、端の次は反対の端', () => {
  const s = [STARTER_SLOTS[0], null, STARTER_SLOTS[1], null, STARTER_SLOTS[2], null];
  assert.equal(nextSlot(s, 0), 2);
  assert.equal(nextSlot(s, 2), 4);
  assert.equal(nextSlot(s, 4), 0, '最後の次は 1 本目');
  assert.equal(nextSlot(s, null), 0, '持っていなければ 1 本目');
  assert.equal(nextSlot(s, 2, -1), 0);
  assert.equal(nextSlot(s, 0, -1), 4, '1 本目の前は最後');
  assert.equal(nextSlot(s, null, -1), 4);
  assert.equal(nextSlot([null, 'pen-black-05', null], 1), 1, '1 本だけなら同じペン');
  assert.equal(nextSlot([null, null, 'no-such-item'], 0), -1, '入っていない');
});
