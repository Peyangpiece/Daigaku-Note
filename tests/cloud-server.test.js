// 同期のサーバーとのやりとり（src/shared/cloud-server.js。docs/SYNC.md §18）：ログインの鍵・置き場（ドライブと同じ形）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_PING_MS,
  authKey,
  connectLive,
  createSyncServer,
  emailProblem,
  fetchHttp,
  normalizeEmail
} from '../src/shared/cloud-server.js';
import {memSyncServer} from './sync-server-mem.js';

test('ログインの鍵：メールアドレスの大文字・合言葉の全角半角をそろえる。合言葉・メールアドレスが違えば違う', async () => {
  const a = await authKey('Taro@Example.com', 'ｐａｌｅｔｔｅ-ｎｏｔｅ-2026');
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(a, await authKey(' taro@example.com', 'palette-note-2026 '));
  assert.notEqual(a, await authKey('taro@example.com', 'palette-note-2027'));
  assert.notEqual(a, await authKey('jiro@example.com', 'palette-note-2026'));
  assert.equal(normalizeEmail(' A@B.jp '), 'a@b.jp');
  assert.equal(emailProblem('a@b.jp'), null);
  assert.ok(emailProblem('ab.jp'));
});

test('作る・ログイン・置く・読む・一覧・消す（ドライブと同じ形）。量を超えたら e.quota', async () => {
  const srv = memSyncServer();
  let token = null;
  const s = createSyncServer({
    http: fetchHttp(srv.fetch),
    getToken: async () => token,
    base: 'https://x',
    sleep: async () => {}
  });
  const auth = 'Q'.repeat(43);
  await assert.rejects(s.login('a@b.jp', auth), (e) => e.unknown === true && e.status === 404);
  token = (await s.login('a@b.jp', auth, {create: true})).token;
  await assert.rejects(s.login('a@b.jp', 'R'.repeat(43)), (e) => e.status === 401 && /違います/.test(e.message));
  assert.deepEqual(await s.put('db', new Uint8Array([1, 2])), {id: 'db'});
  await s.putText('keyring', '{"v":1}');
  assert.deepEqual(
    (await s.list()).map((f) => [f.id, f.name, f.size]),
    [
      ['db', 'db', 2],
      ['keyring', 'keyring', 7]
    ]
  );
  assert.deepEqual([...(await s.get('db'))], [1, 2]);
  await s.remove('db');
  await assert.rejects(s.get('db'), (e) => e.status === 404);
  assert.equal((await s.me()).used, 7);
  await s.logout();
  await assert.rejects(s.list(), (e) => e.status === 401);
});

test('つながらない・5xx は 3 回まで送り直す', async () => {
  let n = 0;
  const http = {
    get: async () => {
      n++;
      if (n === 1) throw new TypeError('network');
      if (n === 2) return {status: 503, json: null};
      return {status: 200, json: {files: []}};
    }
  };
  const s = createSyncServer({http, getToken: async () => 't', sleep: async () => {}});
  assert.deepEqual(await s.list(), []);
  assert.equal(n, 3);
});

test('ログインの印がない：送り直さず、すぐ 401 で止める（つながらない、とは言わない）', async () => {
  let sleeps = 0;
  const s = createSyncServer({
    http: fetchHttp(async () => assert.fail('送らない')),
    base: 'https://x',
    sleep: async () => void sleeps++
  });
  await assert.rejects(s.list(), (e) => e.status === 401 && e.message === 'ログインしていません');
  assert.equal(sleeps, 0);
});

test('すぐ知らせる口：印を副プロトコルで渡してつなぐ。つながった・知らせが来たら onChange。切れたらつなぎ直す', async () => {
  const timers = [];
  const setTimer = (fn, ms) => (timers.push({fn, ms}), timers.length);
  const clearTimer = (id) => id && (timers[id - 1].fn = null);
  const run = async (ms) => {
    const t = timers.findLast((x) => x.fn && x.ms === ms);
    assert.ok(t, `${ms} ミリ秒の予定がある`);
    const fn = t.fn;
    t.fn = null;
    await fn();
  };
  const socks = [];
  class FakeWS {
    constructor(url, protocols) {
      Object.assign(this, {url, protocols, sent: [], readyState: 0});
      socks.push(this);
    }
    send(x) {
      this.sent.push(x);
    }
    close() {
      this.readyState = 3;
    }
  }
  let token = null;
  let changes = 0;
  const live = connectLive({
    getToken: async () => token,
    device: 'pc 1',
    onChange: () => changes++,
    WebSocket: FakeWS,
    base: 'https://api.example.com',
    setTimer,
    clearTimer
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(socks.length, 0, 'ログインしていなければつながない');
  token = 'abc.def';
  await run(15_000);
  assert.equal(socks.length, 1);
  assert.equal(socks[0].url, 'wss://api.example.com/sync/live?d=pc%201');
  assert.deepEqual(socks[0].protocols, ['palettenote', 't.abc.def']);
  socks[0].readyState = 1;
  socks[0].onopen();
  assert.equal(changes, 1, 'つながったら 1 度受ける');
  assert.equal(live.open, true);
  socks[0].onmessage({data: '{"t":"changed"}'});
  socks[0].onmessage({data: 'pong'});
  assert.equal(changes, 2);
  await run(LIVE_PING_MS);
  assert.deepEqual(socks[0].sent, ['ping']);
  socks[0].onclose();
  await run(1000);
  assert.equal(socks.length, 2, '切れたらつなぎ直す');
  live.close();
  assert.equal(socks[1].readyState, 3);
  assert.ok(
    timers.every((t) => !t.fn),
    '閉じたら予定は残らない'
  );
});
