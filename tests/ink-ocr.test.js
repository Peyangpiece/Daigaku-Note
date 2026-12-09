// Mac の手書きの読み取り（main/ink-ocr.js・native/ink-ocr）
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {createInkOcr, inkOcrPath} from '../src/main/ink-ocr.js';

function fakeSpawn({out = '', code = 0, err = '', hang = false}) {
  const calls = [];
  const spawnImpl = (bin) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => (child.killed = true);
    child.stdin = Object.assign(new EventEmitter(), {
      end(data) {
        calls.push({bin, input: JSON.parse(data)});
        if (hang) return;
        setImmediate(() => {
          if (out) child.stdout.emit('data', out);
          if (err) child.stderr.emit('data', err);
          child.emit('close', code);
        });
      }
    });
    return child;
  };
  return {spawnImpl, calls};
}

test('場所：Mac だけ。配布物の Resources を先に見る', () => {
  const has = (set) => (p) => set.includes(p);
  const res = path.join('/R', 'ink-ocr');
  const dev = path.join('/A', 'build', 'ink-ocr', 'ink-ocr');
  assert.equal(inkOcrPath({platform: 'win32', resourcesPath: '/R', root: '/A', exists: () => true}), null);
  assert.equal(inkOcrPath({platform: 'darwin', resourcesPath: '/R', root: '/A', exists: has([res, dev])}), res);
  assert.equal(inkOcrPath({platform: 'darwin', resourcesPath: '/R', root: '/A', exists: has([dev])}), dev);
  assert.equal(inkOcrPath({platform: 'darwin', resourcesPath: '/R', root: '/A', exists: () => false}), null);
});

test('読み取り：線を JSON で渡し、文字を受け取る。失敗・時間切れは Error', async () => {
  assert.equal(createInkOcr({bin: null}), null);
  const ok = fakeSpawn({out: JSON.stringify({text: '原価'})});
  const strokes = [{w: 1, p: [0, 0, 1, 1]}];
  assert.equal(await createInkOcr({bin: '/b', spawnImpl: ok.spawnImpl})({strokes}), '原価');
  assert.deepEqual(ok.calls, [{bin: '/b', input: {strokes}}]);

  const bad = fakeSpawn({out: JSON.stringify({error: '読めない'}), code: 1});
  await assert.rejects(createInkOcr({bin: '/b', spawnImpl: bad.spawnImpl})({strokes}), /読めない/);
  const crash = fakeSpawn({err: 'dyld: missing\nmore', code: 6});
  await assert.rejects(createInkOcr({bin: '/b', spawnImpl: crash.spawnImpl})({strokes}), /dyld: missing$/);
  const hang = fakeSpawn({hang: true});
  await assert.rejects(createInkOcr({bin: '/b', spawnImpl: hang.spawnImpl, timeout: 20})({strokes}), /終わりません/);
});

// 本物（Mac で npm run ink-ocr のあと。CI の test-os が作る）。ブロック体の「HI」を読めるか
const bin = path.resolve('build/ink-ocr/ink-ocr');
test('本物の読み取り（Mac）', {skip: process.platform !== 'darwin' || !existsSync(bin)}, async (t) => {
  // 活字が読めるか（文字認識そのものが動くか）
  const check = execFileSync(bin, ['--check'], {encoding: 'utf8'});
  t.diagnostic(`活字：${check}`);
  assert.match(JSON.parse(check).text, /hello/i, '活字を読めない');
  const line = (x1, y1, x2, y2) => {
    const p = [];
    for (let i = 0; i <= 20; i++) p.push(x1 + ((x2 - x1) * i) / 20, y1 + ((y2 - y1) * i) / 20);
    return {w: 4, p};
  };
  const strokes = [
    line(10, 10, 10, 90),
    line(50, 10, 50, 90),
    line(10, 50, 50, 50),
    line(80, 10, 80, 90),
    line(70, 10, 90, 10),
    line(70, 90, 90, 90)
  ];
  const text = await createInkOcr({bin})({strokes});
  t.diagnostic(`手書き：${JSON.stringify(text)}`);
  const debug = execFileSync(bin, ['--debug'], {input: JSON.stringify({strokes}), encoding: 'utf8'});
  t.diagnostic(`調べ：${debug}`);
  assert.match(text, /H/i);
});
