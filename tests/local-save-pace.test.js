// iPad のデータベースを残す間合い（src/local/save-pace.js）と、別のスレッドで包む形（src/local/seal-core.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import {xchacha20poly1305} from '@noble/ciphers/chacha.js';
import {createSavePacer} from '../src/local/save-pace.js';
import {sealWith, toB64} from '../src/local/seal-core.js';
import {openBlob, sealBlob} from '../src/shared/vault.js';

/** 時計とタイマーを手で進める */
function clock() {
  let t = 0;
  let timers = [];
  return {
    now: () => t,
    setTimer: (fn, ms) => {
      const x = {at: t + ms, fn};
      timers.push(x);
      return x;
    },
    clearTimer: (x) => {
      timers = timers.filter((y) => y !== x);
    },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const x = timers[0];
        if (!x || x.at > end) break;
        timers.shift();
        t = x.at;
        x.fn();
      }
      t = end;
    }
  };
}

const pacer = (c, writes) =>
  createSavePacer({write: () => writes.push(c.now()), delay: 1500, idle: 2000, maxWait: 20000, ...c});

test('触れていなければ、変わってから 1.5 秒で残す（まとめて 1 回）', () => {
  const c = clock();
  const w = [];
  const p = pacer(c, w);
  p.save();
  c.advance(500);
  p.save();
  c.advance(2000);
  assert.deepEqual(w, [1500]);
  assert.equal(p.pending, false);
});

test('ペンが触れているあいだは残さず、離して 2 秒たってから残す', () => {
  const c = clock();
  const w = [];
  const p = pacer(c, w);
  p.input('down');
  p.save();
  c.advance(1500);
  p.input('move');
  c.advance(1500); // 3000：触れたまま
  assert.deepEqual(w, []);
  p.input('up'); // 3000 に離す
  c.advance(1900);
  assert.deepEqual(w, [], '離して 2 秒たつまでは待つ');
  c.advance(200);
  assert.deepEqual(w, [5000]);
});

test('書き続けても、最初の変更から 20 秒たてば残す', () => {
  const c = clock();
  const w = [];
  const p = pacer(c, w);
  p.save();
  for (let i = 0; i < 30; i++) {
    p.input('down');
    c.advance(400);
    p.input('up');
    c.advance(300);
  }
  assert.equal(w.length, 1);
  assert.ok(w[0] >= 20000 && w[0] <= 22000, String(w[0]));
});

test('now はすぐ残し、flush は待っている分だけ残す', () => {
  const c = clock();
  const w = [];
  const p = pacer(c, w);
  p.flush();
  assert.deepEqual(w, [], '待っていなければ何もしない');
  p.input('down');
  p.save();
  c.advance(100);
  p.flush();
  assert.deepEqual(w, [100]);
  assert.equal(p.pending, false);
  p.save({now: true});
  assert.deepEqual(w, [100, 100]);
});

test('別のスレッドで包んだものは vault.js の openBlob で開ける（同じ形）', () => {
  const key = new Uint8Array(32).fill(3);
  const bytes = new TextEncoder().encode('データベースの中身'.repeat(1000));
  const sealed = sealWith(xchacha20poly1305, key, bytes, 'local-db');
  assert.deepEqual(openBlob(key, sealed, 'local-db'), bytes);
  assert.throws(() => openBlob(key, sealed, 'other'), /鍵が違うか/);
  // 頭の 4 バイトと長さは sealBlob と同じ
  const ref = sealBlob(key, bytes, 'local-db');
  assert.equal(sealed.length, ref.length);
  assert.deepEqual(sealed.subarray(0, 4), ref.subarray(0, 4));
  // base64 は Buffer と同じ
  assert.equal(toB64(sealed), Buffer.from(sealed).toString('base64'));
});

test('待って残すときは急がず（別のスレッドで包む）、now・flush は急ぐ（すぐ書き始める）', () => {
  const c = clock();
  const w = [];
  const p = createSavePacer({write: (o) => w.push(o.urgent), ...c});
  p.save();
  c.advance(2000);
  p.save({now: true});
  p.save();
  p.flush();
  assert.deepEqual(w, [false, true, true]);
});
