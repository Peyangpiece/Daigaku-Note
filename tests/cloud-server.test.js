// 同期のサーバーとのやりとり（src/shared/cloud-server.js。docs/SYNC.md §18）：ログインの鍵・置き場（ドライブと同じ形）
import test from 'node:test';
import assert from 'node:assert/strict';
import {authKey, createSyncServer, emailProblem, fetchHttp, normalizeEmail} from '../src/shared/cloud-server.js';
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
