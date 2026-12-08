// 窓口（IPC）を呼んだ画面の確かめ（src/main/ipc/origin.js。v0.32.9）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fromApp} from '../src/main/ipc/origin.js';

test('アプリの画面（file:）からだけ受ける', () => {
  assert.equal(fromApp({senderFrame: {url: 'file:///Applications/x/index.html#/viewer/1'}}), true);
  assert.equal(fromApp({senderFrame: {url: 'https://example.com/'}}), false);
  assert.equal(fromApp({senderFrame: {url: 'http://192.168.0.2:8080/'}}), false);
  assert.equal(fromApp({senderFrame: null}), false, '閉じた画面');
  assert.equal(fromApp(undefined), true, '画面のない呼び出し');
});
