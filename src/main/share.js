// 資料のファイルをアプリの外へ渡す（パソコンだけ。v0.44.3）：
// - ドラッグ：資料のカードをつかんで、Finder・エクスプローラー・LINE のトーク・メールの本文などへ落とす（OS のファイルのドラッグ）
// - コピー：ファイルそのものをクリップボードへ（LINE・メール・Finder に貼り付けられる）。Mac は AppleScript、Windows は PowerShell の
//   Set-Clipboard -LiteralPath（どちらも OS がファイルとして貼れる形で置く。Electron の clipboard はファイルを置けない）
// - 共有（Mac）：OS の共有メニュー（メール・メッセージ・AirDrop など）
// PDF は書き込みを描き込んで上書き保存してあるので、ファイルをそのまま渡せば書き込みも見える（pdf-save.js）
import {BrowserWindow, ShareMenu, ipcMain, nativeImage} from 'electron';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {copyCommand} from './share-command.js';

/** 渡せる資料のファイル（なければ null） */
export function sharablePath(repo, materialId) {
  if (typeof materialId !== 'string' || !materialId) return null;
  const m = repo.get('material', materialId);
  if (!m || m.status !== 'ok' || !m.path || !existsSync(m.path)) return null;
  return m.path;
}

/**
 * 渡す仕組みを作る（main.js が作って ctx.share に置く。窓口は ipc/materials.js の material.copyFile・material.share）。
 * ドラッグだけはここで受ける（画面の dragstart から send で来る。その場で始める必要がある）
 */
export function createShare({repo, iconPath, log = () => {}}) {
  const icon = () => {
    const img = nativeImage.createFromPath(iconPath);
    return img.isEmpty() ? img : img.resize({width: 64, height: 64});
  };
  ipcMain.on('material.dragOut', (e, materialId) => {
    const file = sharablePath(repo, materialId);
    if (!file) return;
    try {
      e.sender.startDrag({file, icon: icon()});
    } catch (err) {
      log(`ドラッグを始められませんでした: ${err.message}`);
    }
  });
  return {
    /** ファイルそのものをクリップボードへ */
    copyFile(materialId) {
      const file = sharablePath(repo, materialId);
      if (!file) return {error: 'ファイルが見つかりません'};
      const c = copyCommand(file);
      if (!c) return {error: 'この OS ではファイルをコピーできません（ドラッグで渡してください）'};
      return new Promise((resolve) =>
        execFile(c.cmd, c.args, {env: {...process.env, ...c.env}, timeout: 15000, windowsHide: true}, (err) =>
          resolve(err ? {error: `コピーできませんでした（${err.message}）`} : {ok: true, name: path.basename(file)})
        )
      );
    },
    /** OS の共有メニュー（Mac：メール・メッセージ・AirDrop など） */
    share(materialId, sender) {
      const file = sharablePath(repo, materialId);
      if (!file) return {error: 'ファイルが見つかりません'};
      if (process.platform !== 'darwin' || typeof ShareMenu !== 'function')
        return {error: '共有メニューは Mac だけです'};
      new ShareMenu({filePaths: [file]}).popup({
        window: (sender && BrowserWindow.fromWebContents(sender)) ?? undefined
      });
      return {ok: true};
    }
  };
}
