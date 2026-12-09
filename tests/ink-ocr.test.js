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

// 本物（Mac で npm run ink-ocr のあと。CI の test-os が作る）
const bin = path.resolve('build/ink-ocr/ink-ocr');
const real = {skip: process.platform !== 'darwin' || !existsSync(bin)};
const run = (args, input = '') => JSON.parse(execFileSync(bin, args, {input, encoding: 'utf8'}));

test('本物の読み取り（Mac）：活字・活字の輪郭をペンの線にしたもの', real, async (t) => {
  // 文字認識そのものが動くか
  const printed = run(['--check']);
  t.diagnostic(`活字：${JSON.stringify(printed)}`);
  assert.match(printed.text, /hello/i);
  // 手書きと同じ描き方（線の座標・向き・倍率）で読めるか
  const ink = run(['--check-ink']);
  t.diagnostic(`輪郭の線：${JSON.stringify(ink)}`);
  assert.match(ink.text, /hel+o\s*123/i, '輪郭の線を読めない（「l」が重なって 1 つになるのは許す）');
});

test('本物の読み取り（Mac）：線がない・入力が JSON でない', real, async () => {
  assert.equal(await createInkOcr({bin})({strokes: []}), '');
  assert.throws(() => execFileSync(bin, [], {input: 'x', stdio: 'pipe'}), /Command failed/);
});
