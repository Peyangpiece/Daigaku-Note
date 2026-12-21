// 資料のファイルをクリップボードへ置くコマンド（src/main/share-command.js）：パスをコマンドの文に埋め込まない
import test from 'node:test';
import assert from 'node:assert/strict';
import {copyCommand} from '../src/main/share-command.js';

test('Mac は osascript に引数で、Windows は PowerShell に環境変数でパスを渡す', () => {
  const file = '/Users/a/授業 "第3回"; rm -rf ~/x.pdf';
  const mac = copyCommand(file, 'darwin');
  assert.equal(mac.cmd, 'osascript');
  assert.equal(mac.args.at(-1), file, 'パスは最後の引数');
  assert.ok(!mac.args.slice(0, -1).some((a) => a.includes(file)), 'AppleScript の文には入れない');
  const win = copyCommand('C:\\Users\\a\\第3回.pdf', 'win32');
  assert.equal(win.cmd, 'powershell.exe');
  assert.match(win.args.join(' '), /Set-Clipboard -LiteralPath \$env:PALETTE_COPY_FILE/);
  assert.equal(win.env.PALETTE_COPY_FILE, 'C:\\Users\\a\\第3回.pdf');
  assert.ok(!win.args.some((a) => a.includes('第3回')), 'コマンドの文には入れない');
  assert.equal(copyCommand('/x.pdf', 'linux'), null);
});
