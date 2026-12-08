// アプリの自動更新（src/main/updater.js）：Electron の部品を偽物にして、起動のときの確かめ・片付け・メニューを確かめる
// （electron-updater で実際に確かめる所は、配布物でしか動かないので扱わない）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createUpdater} from '../src/main/updater.js';

function fakes(version = '0.32.10', answer = 2) {
  const userData = mkdtempSync(path.join(tmpdir(), 'updater-'));
  const shown = [];
  const opened = [];
  const app = {
    getPath: (k) => (k === 'userData' ? userData : path.join(userData, 'exe')),
    getVersion: () => version,
    isPackaged: false,
    focus: () => {}
  };
  const dialog = {
    showMessageBox: async (opts) => {
      shown.push(opts);
      return {response: answer};
    }
  };
  const shell = {openExternal: (u) => opened.push(['url', u]), openPath: async (p) => opened.push(['path', p])};
  const updater = createUpdater({app, dialog, shell, net: {}});
  return {userData, shown, opened, updater};
}
const expectFile = (d) => path.join(d, 'update-expected.json');
const logOf = (d) => readFileSync(path.join(d, 'logs', 'updater.log'), 'utf8');

test('起動：前に入れ替えると書いた版になっていれば、記録に残すだけ（知らせない）', async () => {
  const f = fakes('0.32.10');
  writeFileSync(expectFile(f.userData), JSON.stringify({from: '0.32.9', to: '0.32.10'}));
  await f.updater.start();
  assert.equal(f.shown.length, 0);
  assert.equal(existsSync(expectFile(f.userData)), false, '書いたものは消す');
  assert.match(logOf(f.userData), /0\.32\.10 に入れ替わりました/);
  assert.match(logOf(f.userData), /開発中のため更新を確かめません/);
});

test('起動：入れ替わっていなければ、手動の手順を知らせる。「ダウンロードのページを開く」で Releases を開く', async () => {
  const f = fakes('0.32.9', 0);
  writeFileSync(expectFile(f.userData), JSON.stringify({from: '0.32.9', to: '0.32.10'}));
  await f.updater.start();
  assert.equal(f.shown.length, 1);
  assert.match(f.shown[0].message, /0\.32\.10 に入れ替えられませんでした/);
  assert.match(f.shown[0].detail, /いまの版は 0\.32\.9 のまま/);
  assert.deepEqual(f.opened, [['url', 'https://github.com/Peyangpiece/Daigaku-Note/releases/latest']]);
  assert.equal(existsSync(expectFile(f.userData)), false, '次の起動では知らせない');
  assert.match(logOf(f.userData), /ERROR.*入れ替わっていません/);
});

test('起動：「更新の記録を開く」で記録のファイルを開く。壊れた書き置きでは知らせない', async () => {
  const f = fakes('0.32.9', 1);
  writeFileSync(expectFile(f.userData), JSON.stringify({to: '0.33.0'}));
  await f.updater.start();
  assert.deepEqual(f.opened, [['path', f.updater.logFile]]);
  const g = fakes('0.32.9');
  writeFileSync(expectFile(g.userData), '{壊れている');
  await g.updater.start();
  assert.equal(g.shown.length, 0);
});

test('起動：入れ終わった版の .dmg と途中のダウンロードを片付け、いまより新しい版の .dmg は残す', async () => {
  const f = fakes('0.32.10');
  const dir = path.join(f.userData, 'updates');
  mkdirSync(dir, {recursive: true});
  const names = [
    'daigaku-note-0.32.9-mac-arm64.dmg',
    'daigaku-note-0.32.10-mac-arm64.dmg',
    'daigaku-note-0.32.11-mac-arm64.dmg',
    'daigaku-note-0.32.11-mac-arm64.dmg.download',
    'memo.txt'
  ];
  for (const n of names) writeFileSync(path.join(dir, n), 'x');
  await f.updater.start();
  assert.deepEqual(
    names.map((n) => existsSync(path.join(dir, n))),
    [false, false, true, false, true]
  );
});

test('メニュー：ふだんは「新しい版を確認」だけ。開発中に押すと、確かめない旨を知らせる', async () => {
  const f = fakes();
  const items = f.updater.menuItems();
  assert.deepEqual(
    items.map((i) => i.label),
    ['新しい版を確認']
  );
  await items[0].click();
  assert.equal(f.shown.length, 1);
  assert.match(f.shown[0].message, /開発中のパレットノートは更新を確かめません/);
  assert.equal(f.updater.postpone(), false, '入れ替えを待っていなければ、取りやめるものはない');
  assert.equal(f.updater.replacing(), false);
});
