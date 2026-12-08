// 窓口（IPC）を呼んだ画面がアプリの画面かを確かめる（v0.32.9）。ipc/index.js の handle が使う

/** 送ってきた画面がアプリの画面か（file: の URL）。画面のない呼び出し（senderFrame を持たない。テストなど）は通す */
export function fromApp(e) {
  if (!e || !('senderFrame' in e)) return true;
  const url = e.senderFrame?.url;
  if (!url) return false; // 画面が閉じた・移った
  return url.startsWith('file:');
}
