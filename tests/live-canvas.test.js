import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveCanvas} from '../src/renderer/views/viewer/live-canvas.js';

// キャンバス・窓の代わり：描いた手順を覚える
function fakes({raw = true, ink = false} = {}) {
  const canvases = [];
  const doc = {
    body: {append: () => {}},
    createElement: () => {
      const ops = [];
      const ctx = new Proxy(
        {ops},
        {
          get: (t, k) => (k in t ? t[k] : (...a) => ops.push([k, ...a])),
          set: (t, k, v) => (ops.push([`=${String(k)}`, v]), true)
        }
      );
      const c = {style: {}, setAttribute() {}, getContext: (_, o) => ((c.opts = o), ctx), ctx};
      canvases.push(c);
      return c;
    }
  };
  const listeners = new Map();
  const win = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 2,
    navigator: ink
      ? {ink: {requestPresenter: async () => ({updateInkTrailStartPoint: (...a) => (win.trail ??= []).push(a)})}}
      : {},
    addEventListener: (t, f) => listeners.set(t, f),
    removeEventListener: (t) => listeners.delete(t),
    listeners
  };
  if (raw) win.onpointerrawupdate = null;
  return {doc, win, canvases};
}
const ev = (x, y, more = {}) => ({pointerId: 3, clientX: x, clientY: y, pressure: 0.5, ...more});

test('書いている途中の線：低遅延のキャンバスに、間の点まですぐ描き、予測の点は別に描いて消す。離したら見張りをやめる', () => {
  const {doc, win, canvases} = fakes();
  const live = createLiveCanvas({doc, win});
  assert.equal(live.rawEvent, 'pointerrawupdate');
  const s = live.begin(ev(10, 10), {color: '#123456', width: 4, thinning: 0.4, even: false});
  assert.ok(s);
  const [base, ahead] = canvases;
  assert.deepEqual(base.opts, {desynchronized: true, alpha: true});
  assert.equal(base.width, 1600, '画面の細かさに合わせる');
  assert.ok(
    base.ctx.ops.some(([k]) => k === 'arc'),
    '書き始めの点'
  );
  const move = win.listeners.get('pointerrawupdate');
  move({
    ...ev(20, 10),
    getCoalescedEvents: () => [ev(14, 10, {pressure: 1}), ev(20, 10, {pressure: 0.25})],
    getPredictedEvents: () => [ev(26, 10)]
  });
  const lines = base.ctx.ops.filter(([k]) => k === 'lineTo');
  assert.deepEqual(
    lines.map((x) => x.slice(1)),
    [
      [14, 10],
      [20, 10]
    ],
    '間の点まで描く'
  );
  // 太さは筆圧で変わる（ページの線と同じ式）
  const widths = base.ctx.ops.filter(([k]) => k === '=lineWidth').map(([, v]) => v);
  assert.deepEqual(widths.slice(-2), [(4 + 4 * 1.4) / 2, (4 * 1.4 + 4 * 0.8) / 2]);
  assert.ok(
    ahead.ctx.ops.some(([k, x]) => k === 'lineTo' && x === 26),
    '予測の点'
  );
  move({...ev(30, 10)});
  assert.ok(
    ahead.ctx.ops.some(([k]) => k === 'clearRect'),
    '前の予測の点は消す'
  );
  // ほかのペンの動きは描かない
  const n = base.ctx.ops.length;
  move({...ev(99, 99), pointerId: 9});
  assert.equal(base.ctx.ops.length, n);
  win.listeners.get('pointerup')(ev(30, 10));
  assert.equal(win.listeners.has('pointerrawupdate'), false, '離したら見張りをやめる');
  // 消すと描き直す（残っている線だけ）
  const t = live.begin(ev(50, 50), {color: '#000', width: 2});
  live.done(s);
  const after = base.ctx.ops.slice(base.ctx.ops.findLastIndex(([k]) => k === 'clearRect'));
  assert.ok(
    after.some(([k, x]) => k === 'arc' && x === 50),
    'まだ書いている線は残す'
  );
  assert.ok(!after.some(([k, x]) => k === 'arc' && x === 10), '消した線は描かない');
  live.done(t);
  live.done(t); // 2 度呼んでも困らない
});

test('Windows のペン先までの線（navigator.ink）があれば頼み、予測の点は描かない。pointerrawupdate がなければ pointermove', async () => {
  const {doc, win, canvases} = fakes({raw: false, ink: true});
  const live = createLiveCanvas({doc, win});
  assert.equal(live.rawEvent, 'pointermove');
  live.begin(ev(10, 10), {color: '#ff0000', width: 3});
  await new Promise((ok) => setTimeout(ok, 0));
  win.listeners.get('pointermove')({...ev(20, 10), getPredictedEvents: () => [ev(30, 10)]});
  assert.equal(win.trail.length, 1);
  assert.deepEqual(win.trail[0][1], {color: '#ff0000', diameter: 3});
  assert.ok(!canvases[1].ctx.ops.some(([k]) => k === 'lineTo'), 'OS が描くので予測の点は描かない');
});

test('途中の線の太さ（v0.38.2）：ページの線と同じく、書き始めを細くし、当たりの向き・手ごたえで変える', async () => {
  const {liveWidth} = await import('../src/renderer/views/viewer/live-canvas.js');
  const s = {width: 4, thinning: 0.4, taper: 8, sweet: 0, grain: 0, even: false};
  s.points = [
    [0, 0, 0.5],
    [4, 0, 0.5],
    [8, 0, 0.5],
    [12, 0, 1]
  ];
  s.along = [0, 4, 8, 12];
  assert.equal(liveWidth(s, 0), 4 * 0.35, '書き始めは細い');
  assert.equal(liveWidth(s, 2), 4, '細くする長さを過ぎれば元の太さ');
  assert.ok(Math.abs(liveWidth(s, 3) - 4 * 1.4) < 1e-9, '筆圧で太くなる');
  assert.equal(liveWidth({...s, even: true}, 0), 4, '筆圧なしは同じ太さ');
  const side = liveWidth({...s, taper: 0, sweet: 0.3}, 1);
  assert.ok(Math.abs(side - 4 * 0.7) < 1e-9, '横の線は当たりの向きから外れて細い');
  const up = {...s, taper: 0, sweet: 0.3, points: s.points.map(([x, y, p]) => [y, x, p])};
  assert.equal(liveWidth(up, 1), 4, '縦の線は細くならない');
  assert.notEqual(
    liveWidth({...s, taper: 0, grain: 0.2}, 1),
    liveWidth({...s, taper: 0, grain: 0.2}, 2),
    '手ごたえで太さがゆらぐ'
  );
});
