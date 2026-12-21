// ファイルをクリップボードへ置くコマンド（main/share.js が使う。v0.44.3）。Electron の clipboard はファイルを置けないので OS の道具を使う。副作用なし

/** ファイルをクリップボードへ置くコマンド（OS ごと）。置けない OS は null */
export function copyCommand(file, platform = process.platform) {
  if (platform === 'darwin')
    return {
      cmd: 'osascript',
      // パスは引数で渡す（AppleScript の文に埋め込まない）
      args: ['-e', 'on run argv', '-e', 'set the clipboard to (POSIX file (item 1 of argv))', '-e', 'end run', file],
      env: {}
    };
  if (platform === 'win32')
    return {
      cmd: 'powershell.exe',
      // パスは環境変数で渡す（コマンドの文に埋め込まない）
      args: ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath $env:PALETTE_COPY_FILE'],
      env: {PALETTE_COPY_FILE: file}
    };
  return null;
}
