// Office のファイル（.docx・.pptx・.xlsx）を PDF にする（v0.46.0）。PDF にすれば、いつもの編集画面で書き込める
// （ipc/materials.js の material.toPdf）。外のアプリ（Office・LibreOffice）は使わず、アプリの中の隠した窓で表示して印刷する：
// 1. 隠した窓（BrowserWindow、表示しない）で office/convert.html を開く。この窓は Node・IPC を持たず（sandbox）、
//    外への接続は止める（file: と data:・blob: だけ）。ファイルの中に外の絵へのリンクがあっても取りに行かない
// 2. convert.js がファイルを HTML にする（スライドは 1 枚 1 ページ、文書・表は印刷のページに）
// 3. printToPDF で PDF にする（字は PDF の文字として残るので、検索・AI ペン・暗記に使える）
// 見た目は Office と同じにはならない（字体・図形・グラフの一部）。元のファイルはそのまま残す
import {BrowserWindow, session} from 'electron';
import {promises as fsp} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {officeKind} from '../shared/office.js';

/** 変える大きさの上限（これより大きいファイルは、Office で開いてもらう） */
export const OFFICE_MAX = 80 * 1024 * 1024;
/** 1 つのファイルを変える時間の上限 */
const TIMEOUT_MS = 90_000;
const PARTITION = 'office-convert';

let guarded = false;
/** 変える窓の session：アプリの中のファイルと data:・blob: のほかは読みに行かない（root はアプリの一番上のフォルダ） */
function guardSession(root) {
  const ses = session.fromPartition(PARTITION);
  if (guarded) return ses;
  guarded = true;
  // file: はアプリの中（変える窓のページと部品）だけ。ファイルの中に書かれた、パソコンのほかのファイルへのリンクは読まない
  const app = pathToFileURL(root).href.replace(/\/?$/, '/');
  ses.webRequest.onBeforeRequest((d, cb) => cb({cancel: !(/^(data|blob):/i.test(d.url) || d.url.startsWith(app))}));
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  return ses;
}

/**
 * @param {{dir: string, log?: (m: string) => void}} o dir は src/main（office/convert.html の場所）
 */
export function createOfficePdf({dir, log = () => {}}) {
  let chain = Promise.resolve(); // 1 つずつ変える（重い処理を重ねない）

  async function convertOnce(file) {
    const kind = officeKind(file);
    if (!kind) throw new Error('この種類のファイルは PDF にできません');
    const bytes = await fsp.readFile(file);
    if (bytes.length > OFFICE_MAX) throw new Error('ファイルが大きすぎるため、PDF にできません（80MB まで）');
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        session: guardSession(path.resolve(dir, '..', '..')),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false
      }
    });
    win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    const timer = setTimeout(() => win.destroy(), TIMEOUT_MS);
    try {
      await win.loadFile(path.join(dir, 'office', 'convert.html'));
      const r = await win.webContents.executeJavaScript(
        `window.officeRender(${JSON.stringify(kind)}, ${JSON.stringify(bytes.toString('base64'))})`,
        true
      );
      if (!r?.pages) throw new Error('中身を読み取れませんでした');
      const pdf = await win.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
        margins: {marginType: 'none'},
        generateDocumentOutline: false
      });
      log(
        `PDF にしました：${path.basename(file)}（${r.pages} ${kind === 'pptx' ? '枚' : kind === 'xlsx' ? 'シート' : '区切り'}）`
      );
      return pdf;
    } catch (e) {
      if (win.isDestroyed()) throw new Error('時間がかかりすぎたため、PDF にできませんでした');
      throw e;
    } finally {
      clearTimeout(timer);
      if (!win.isDestroyed()) win.destroy();
    }
  }

  return {
    /** file を PDF にした中身（Buffer）を返す */
    convert(file) {
      const run = chain.then(() => convertOnce(file));
      chain = run.catch(() => {});
      return run;
    }
  };
}
