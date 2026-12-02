// 同じ Wi-Fi の呼び鈴（src/shared/doorbell.js。docs/SYNC.md §17）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {signRing, verifyRing} from '../src/shared/doorbell.js';
import {deriveKeys} from '../src/shared/vault-keys.js';

const keys = deriveKeys(new Uint8Array(32).fill(3));
const other = deriveKeys(new Uint8Array(32).fill(4));

test('呼び鈴：同じ鍵の印だけ通す。用途・時刻・番号の使い回しも通さない', () => {
  const now = 1_800_000_000_000;
  const seen = new Map();
  const m = signRing(keys.ring, {dev: 'ipad', now});
  assert.equal(verifyRing(other.ring, m, {now, seen: new Map()}), false, '別の鍵');
  assert.equal(verifyRing(keys.ring, m, {now, seen, purpose: 'wait'}), false, '別の用途');
  assert.equal(verifyRing(keys.ring, m, {now: now + 3 * 60 * 1000, seen: new Map()}), false, '古い');
  assert.equal(verifyRing(keys.ring, {...m, d: 'pc'}, {now, seen: new Map()}), false, '端末を書き換えた');
  assert.equal(verifyRing(keys.ring, m, {now, seen}), true);
  assert.equal(verifyRing(keys.ring, m, {now, seen}), false, '同じ番号は 1 度だけ');
  assert.equal(verifyRing(keys.ring, {p: 'ring'}, {now, seen}), false);
  assert.notDeepEqual(keys.ring, keys.enc, '中身を包む鍵とは別');
});

test('サーバーの呼び鈴：正しい印なら知らせ、待つ（送ったらすぐ答える）。違う鍵・使い回しは断る', async () => {
  const {createMobileServer} = await import('../src/main/mobile/server.js');
  const seen = new Map();
  let pokes = 0;
  let version = 0;
  const waiters = new Set();
  const ring = {
    check: (msg, purpose) => verifyRing(keys.ring, msg, {purpose, seen}),
    poke: () => pokes++,
    wait: (after, ms) =>
      new Promise((resolve) => {
        if (version > after) return resolve({v: version});
        const done = () => resolve({v: version});
        waiters.add(done);
        setTimeout(done, ms);
      })
  };
  const server = createMobileServer({devices: {}, api: {}, ring});
  const port = await server.start(0, null);
  const post = (p, body) =>
    fetch(`http://127.0.0.1:${port}${p}`, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain'},
      body: JSON.stringify(body)
    });
  try {
    const m = signRing(keys.ring, {dev: 'ipad'});
    let r = await post('/m/ring', m);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.equal(pokes, 1);
    assert.equal((await post('/m/ring', m)).status, 403, '使い回し');
    assert.equal((await post('/m/ring', signRing(other.ring, {dev: 'x'}))).status, 403, '違う鍵');
    // 待つ：パソコンが送ったら（version が進んだら）すぐ答える
    const waiting = post('/m/ring/wait', {...signRing(keys.ring, {purpose: 'wait', dev: 'ipad'}), after: 0});
    await new Promise((res) => setTimeout(res, 100));
    version = 1;
    for (const w of waiters) w();
    r = await waiting;
    assert.deepEqual(await r.json(), {v: 1});
  } finally {
    await server.stop();
  }
});
