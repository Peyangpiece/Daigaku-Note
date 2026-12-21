// Mac App Store の版（process.mas。docs/APPSTORE.md「Mac App Store」）。
// App Store のアプリは App Sandbox の中で動く：ファイルは、アプリの入れ物（~/Library/Containers/jp.daigakunote.ipad）の中と、
// 本人が開く・保存の窓で選んだものだけ使える。選んだフォルダを次の起動でも使うには、選んだときに「しおり」（security-scoped bookmark）を
// もらって覚えておき、起動のたびに app.startAccessingSecurityScopedResource で開け直す。しおりは Mac ごとのものなので、
// 設定（同期することがある）ではなく userData の mas-bookmarks.json に置く
import {readFileSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAS = globalThis.process?.mas === true;

/**
 * 既定の保存先を置く場所。ふだんはデスクトップ（デスクトップ/パレットノート）。Mac App Store の版はデスクトップに書けないので、
 * アプリの入れ物の中の「書類」（~/Library/Containers/jp.daigakunote.ipad/Data/Documents）。設定 → 保存先 で好きなフォルダを選べる
 */
export const storageBase = (app, mas = MAS) => app.getPath(mas ? 'documents' : 'desktop');

/** 本人のホームフォルダ。App Sandbox の中では app.getPath('home') がアプリの入れ物を指すので、アカウントの情報から取る */
export const realHome = (app, mas = MAS) => (mas ? os.userInfo().homedir : app.getPath('home'));

const MAX = 200; // 覚えるしおりの数の上限（古いものから捨てる）

/**
 * 選んだフォルダのしおりを覚えて、起動のたびに開け直す
 * @param {{file: string, start: (data: string) => (() => void) | void, log?: (m: string) => void}} o
 */
export function createBookmarks({file, start, log = () => {}}) {
  const opened = new Map(); // パス → 使い終わりを知らせる関数
  const load = () => {
    try {
      const v = JSON.parse(readFileSync(file, 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  };
  const open = (dir, data) => {
    if (opened.has(dir)) return true;
    try {
      opened.set(dir, start(data) ?? (() => {}));
      return true;
    } catch (e) {
      log(`フォルダを開け直せませんでした（${path.basename(dir)}）: ${e?.message ?? e}`);
      return false;
    }
  };
  return {
    /** 覚えているしおりを全部開け直す（起動のとき）。開けた数を返す */
    restore() {
      let n = 0;
      for (const [dir, data] of Object.entries(load())) if (typeof data === 'string' && open(dir, data)) n++;
      return n;
    },
    /** 窓で選んだパスと、そのしおり（dialog の bookmarks。同じ順）を覚える */
    remember(paths = [], bookmarks = []) {
      const all = load();
      let changed = false;
      paths.forEach((p, i) => {
        const data = bookmarks[i];
        if (typeof p !== 'string' || typeof data !== 'string' || !data) return;
        delete all[p]; // 新しいものを後ろへ（上限を超えたら古いものから捨てる）
        all[p] = data;
        open(p, data);
        changed = true;
      });
      if (!changed) return;
      const keep = Object.entries(all).slice(-MAX);
      try {
        writeFileSync(file, JSON.stringify(Object.fromEntries(keep)));
      } catch (e) {
        log(`フォルダのしおりを保存できませんでした: ${e?.message ?? e}`);
      }
    },
    /** 開いているパス（確かめる用） */
    get opened() {
      return [...opened.keys()];
    }
  };
}

/**
 * 開く窓を出す。Mac App Store の版ではしおりももらって覚える（ctx.bookmarks がないときはそのまま）
 * @param {{dialog: any, win?: any, opts: object, bookmarks?: ReturnType<typeof createBookmarks> | null}} o
 */
export async function openDialogKeep({dialog, win, opts, bookmarks}) {
  const o = bookmarks ? {...opts, securityScopedBookmarks: true} : opts;
  const r = win ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o);
  if (bookmarks && !r.canceled) bookmarks.remember(r.filePaths, r.bookmarks);
  return r;
}
