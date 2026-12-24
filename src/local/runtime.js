// iPad のアプリの中で、パソコンの窓口（src/main/ipc）を動かす（docs/SYNC.md §8）。
// データベースは sql.js（src/shared/sqljs-db.js）、ファイルは vfs.js、Electron と Node は shims/ の代わり。
// パソコンにしかないもの（LMS の同期・ブラウザ・フォルダの見張り・スマホ・Google との連携）は、ここでは用意しない
// （使えば「iPad ではできない」）。戻り：{repo, ctx, handlers}
import {Repo} from '../main/db/repo.js';
import {registerIpc} from '../main/ipc/index.js';
import {LITE_PRODUCT} from '../shared/lite.js';
import {createCatalogClient} from '../main/course-catalog.js';
import {FileManager} from '../main/sync/files.js';
import {createFolders} from '../main/folders.js';
import {SqlJsDatabase} from '../shared/sqljs-db.js';
import {createQuizService} from '../main/quiz/service.js';
import {promises as fsp} from 'node:fs';

const NOT_HERE = 'この操作は iPad ではできません（パソコンで開いてください）';
const notHere = () => {
  throw new Error(NOT_HERE);
};

/** db：SqlJsDatabase（または bytes から作る）。onChange：データベースを変えた（保存する） */
export function startLocal({SQL, bytes, db = null, log = console, onChange = () => {}}) {
  const database = db ?? new SqlJsDatabase(SQL, bytes);
  database.exec('PRAGMA foreign_keys=ON;');
  const repo = new Repo(database);
  const logger = {info: (m) => log.info?.(m), warn: (m) => log.warn?.(m), error: (m) => log.error?.(m)};
  const ctx = {db: database, repo, log: logger};
  // 秘密（Claude の API キー）：iPad のアプリならキーチェーン（ipad/ios/App/App/SecretStore.swift）。ほかでは置かない
  const store = globalThis.window?.Capacitor?.isNativePlatform?.()
    ? globalThis.window.Capacitor.Plugins?.SecretStore
    : null;
  ctx.secrets = store
    ? {
        available: async () => true,
        get: async (key) => {
          const v = (await store.get({key}))?.value;
          if (v == null) return null;
          try {
            return JSON.parse(v);
          } catch {
            return null;
          }
        },
        set: async (key, value) => void (await store.set({key, value: JSON.stringify(value)})),
        remove: async (key) => void (await store.remove({key}))
      }
    : {available: async () => false, get: async () => null, set: async () => {}, remove: async () => {}};
  ctx.rootDir = () => repo.getSetting('storage.root') || '/app/desktop/パレットノート';
  ctx.files = new FileManager({
    repo,
    root: ctx.rootDir,
    // iPad にはゴミ箱がないので消す（ノートを消す・付箋を消すときに使う。v0.30.3。前は使えず、iPad でノートを消せなかった）
    trash: async (p) => fsp.rm(p, {recursive: true, force: true}),
    quarantine: async () => {},
    log: (m) => logger.info(m)
  });
  ctx.folders = createFolders({repo, rootDir: () => ctx.rootDir(), log: (m) => logger.info(m)});
  // パソコンにしかないもの
  ctx.registry = {list: () => [], get: () => null, connectors: () => []};
  ctx.engine = {run: notHere, status: () => ({running: false})};
  ctx.jobs = {enqueue: notHere, list: () => [], status: () => ({})};
  ctx.importer = {list: () => [], scan: notHere};
  ctx.browser = {state: 'none', message: ''};
  // AI（Palette AI・クイズへの質問。v0.39.0）：本人の Claude の API キーで、iPad から直接 Claude に聞く。
  // Claude Code・Codex はパソコンのコマンドなので、iPad では探さない（API キーだけ）
  ctx.quiz = store
    ? createQuizService({
        repo,
        secrets: ctx.secrets,
        log: (m) => logger.info(m),
        detect: async () => ({}),
        clientOptions: {dangerouslyAllowBrowser: true}
      })
    : null;
  ctx.local = true;
  // 同じ大学の授業の候補（SPEC §8.9）：iPad のアプリの中から直接サーバーへ
  ctx.catalog = createCatalogClient({repo, log: (m) => logger.info(m)});
  // 手書きの文字の読み取り（shared/ink-text.js）：iPad のアプリの中なら Apple の文字認識（ipad/ios/App/App/InkText.swift）
  const ink = globalThis.window?.Capacitor?.isNativePlatform?.() ? globalThis.window.Capacitor.Plugins?.InkText : null;
  if (ink) ctx.inkRecognize = async ({strokes}) => (await ink.recognize({strokes}))?.text ?? '';
  // ライト（App Store の購入。shared/lite.js）：購入の部品（StoreKit）が入った版だけ。なければ画面にも出さない
  const lite = globalThis.window?.Capacitor?.isNativePlatform?.() ? globalThis.window.Capacitor.Plugins?.Lite : null;
  if (lite)
    ctx.lite = {
      status: () => lite.status({product: LITE_PRODUCT}),
      buy: () => lite.buy({product: LITE_PRODUCT}),
      restore: () => lite.restore(),
      manage: () => lite.manage()
    };
  registerIpc(ctx);
  // 窓口を呼ぶ（パソコンの ipcMain.handle と同じく、失敗は {error} で返す）。変えたら onChange
  const call = async (ch, arg, sender = null) => {
    const fn = ctx.handlers.get(ch);
    if (!fn) return {error: NOT_HERE};
    try {
      const r = await fn(arg ?? {}, sender ? {senderFrame: sender, sender} : undefined);
      onChange(ch, r);
      return r;
    } catch (e) {
      logger.warn(`local ${ch}: ${e.message}`);
      return {error: e.message};
    }
  };
  return {repo, ctx, handlers: ctx.handlers, call, db: database};
}
