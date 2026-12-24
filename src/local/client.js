// iPad のアプリの中の窓口（docs/SYNC.md §8・§15）：パソコンと同じ画面（src/pad/bridge.js）が話す相手。
// /m/app/client.js と同じ名前を出す。中身は、このアプリの中で動かすパソコンの窓口（runtime.js）。
// - iPad のアプリは、開くとすぐホーム（v0.28.0）。ログインしていなくても、この iPad の中のデータで使える
// - データ：この iPad で書いたデータベース（local-db）と、同期のサーバー（docs/SYNC.md §18。もとは Google ドライブ。
//   コードの中では「ドライブ」と呼ぶ）から読み込んで暗号化したまま置いたもの（pull.js）
// - ログイン（メールアドレスと合言葉）・サーバーから読み込む・送るは、設定 → データ から（iPadCloud）
import {createPadApi, createPadHub} from '../main/mobile/pad.js';
import {setPadTap, tapPad} from '../main/frames.js';
import {createRelay} from '../shared/relay.js';
import {relParts, removedNoteFiles, renameNoteFiles} from '../shared/changes.js';
import {LAN_NAME, signRing} from '../shared/doorbell.js';
import {originalPath, readBase} from '../main/pdf-save.js';
import {PAD_QUIET} from '../shared/pad-channels.js';
import {createPadTaskNotify} from './task-notify.js';
import {createSavePacer} from './save-pace.js';
import {openBlob, openJson, sealBlob, sealJson} from '../shared/vault.js';
import {canPush, createPusher} from '../main/cloud/sync.js';
import {promises as fsp} from 'node:fs';
import {authKey, connectLive, createSyncServer, emailProblem, normalizeEmail} from '../shared/cloud-server.js';
import {pull} from '/cloud/pull.js';
import {deriveKeys, fingerprint} from '../shared/vault-keys.js';
import {
  KEYRING,
  keyringBytes,
  makeKeyring,
  openKeyring,
  passphraseProblem,
  readKeyringBytes
} from '../shared/keyring.js';
import {startLocal} from './runtime.js';
import {SqlJsDatabase} from '../shared/sqljs-db.js';
import {sha256} from '@noble/hashes/sha2.js';
import {vfs} from './vfs.js';
import {store, fromB64, toB64, http} from '/cloud/native.js';

export class NotPaired extends Error {}
export class Busy extends Error {}
export class Unreachable extends Error {}

const CLOUD = 'palette.cloud'; // 同期：ログインの印（token）・メールアドレス・サーバーの鍵・鍵の印
const LOCAL_KEY = 'palette.local.key'; // この iPad の中に置くもの（local-db・書いたファイル）を包む鍵
const LOCAL_META = 'palette.localdb'; // iPad で変えたデータベースの元（ドライブのデータベースのハッシュ）
export const LOCAL_DB = 'local-db';

// データベースを包んで base64 にするのは、画面とは別のスレッドで（seal-worker.js。v0.43.4）。作れない・止まったときは画面で
let sealer = null;
let sealSeq = 0;
const sealWaiting = new Map();
function sealerWorker() {
  if (sealer !== null) return sealer || null;
  try {
    const w = new Worker(new URL('./seal-worker.js', import.meta.url), {type: 'module'});
    w.onmessage = ({data: {id, b64, error}}) => {
      const p = sealWaiting.get(id);
      sealWaiting.delete(id);
      if (error) p?.reject(new Error(error));
      else p?.resolve(b64);
    };
    w.onerror = (e) => {
      // 読み込めなかったなど：待っているものは画面で包み直し、このあとも画面で包む
      e.preventDefault?.();
      sealer = false;
      for (const p of sealWaiting.values()) p.reject(new Error('worker'));
      sealWaiting.clear();
    };
    sealer = w;
  } catch {
    sealer = false;
  }
  return sealer || null;
}
/** 包んで base64 にする。別のスレッドで（だめなら画面で） */
async function sealB64(key, bytes, name) {
  const w = sealerWorker();
  if (w) {
    try {
      const id = ++sealSeq;
      return await new Promise((resolve, reject) => {
        sealWaiting.set(id, {resolve, reject});
        w.postMessage({id, key, bytes, name}); // bytes は写す（失敗したとき画面で包み直せるように）
      });
    } catch (e) {
      console.warn('別のスレッドで包めませんでした。画面で包みます', e);
    }
  }
  return toB64(sealBlob(key, bytes, name));
}

const json = (k) => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? 'null');
  } catch {
    return null;
  }
};

const cloudState = () => json(CLOUD) ?? {};
const saveCloud = (patch) => {
  const next = {...cloudState(), ...patch};
  for (const k of Object.keys(next)) if (next[k] == null) delete next[k];
  localStorage.setItem(CLOUD, JSON.stringify(next));
  return next;
};

/**
 * この iPad の中に置くものを包む鍵。初めて開いたときに作る。
 * 前の版（v0.27 まで）は、ドライブの鍵で包んでいたので、ドライブの鍵があればそれを引き継ぐ（いまの local-db をそのまま開ける）
 */
function localMaster() {
  let k = localStorage.getItem(LOCAL_KEY);
  if (!k) {
    k = cloudState().key ?? toB64(crypto.getRandomValues(new Uint8Array(32)));
    localStorage.setItem(LOCAL_KEY, k);
  }
  return fromB64(k);
}

export const standalone = () => true;
export const initPairing = () => 'stored';
export const paired = () => true;
export const forget = () => {};
export const hello = async () => ({ok: true});

/** 読み込んだデータを開いて、パソコンの窓口を動かす。戻り：{pad, local, notice} */
async function boot() {
  const cloud = cloudState();
  const keys = deriveKeys(localMaster()); // この iPad の中に置くもの
  const driveKeys = cloud.key ? deriveKeys(fromB64(cloud.key)) : null; // ドライブから読み込んだもの
  // ドライブから読み込んだ目録（連携していない・まだ読み込んでいないときは null：iPad だけで始める）
  const mf = driveKeys ? await store.get('manifest') : null;
  const manifest = mf ? openJson(driveKeys.enc, mf, 'manifest') : null;
  const readBlob = async (name) => {
    const b = await store.get(name);
    if (!b)
      throw new Error('ファイルがこの iPad にありません。設定 → データ で、もう一度ドライブから読み込んでください');
    return openBlob(driveKeys.enc, b, name);
  };
  // iPad で変えたデータベースがあり、同じドライブのデータベースから始めたものならそれを使う
  const meta = json(LOCAL_META);
  const local = await store.get(LOCAL_DB);
  let bytes;
  let notice = '';
  let base = manifest?.db?.sha256 ?? null;
  if (local && (meta?.base ?? null) === base) bytes = openBlob(keys.enc, local, LOCAL_DB);
  else if (manifest) {
    if (local) notice = 'パソコンのデータが新しくなったので、iPad で書いたものの代わりにパソコンのものを開きました';
    bytes = await readBlob(manifest.db.name);
  } else bytes = null; // iPad だけで新しく始める（空のデータベース）
  // sql.js（index.html で読む sql-wasm-browser.js）
  const SQL = await window.initSqlJs({locateFile: (f) => `/m/p/node_modules/sql.js/dist/${f}`});
  // パソコンの場所 → ドライブから読み込んだもの
  vfs.mountPrefix('/app/node_modules', async (rel) => {
    const r = await fetch(`/m/p/node_modules/${rel}`);
    return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
  });
  const db = new SqlJsDatabase(SQL, bytes);
  await migrateLocal(db); // 新しく始める・アプリがデータより新しいときに、データベースの作りをそろえる
  const local_ = startLocal({db, log: console});
  // 保存（v0.29.1・v0.43.4）：変わってから少し待って残す。ペンや指が画面に触れているあいだは待つ（残すのは重く、
  // 書いている線が引っかかるので）。ただし最初の変更から 20 秒たてば残す（save-pace.js）。書いた中身は残す時点のもの。
  // 待って残すときは、包むのを別のスレッドで。すぐ残すとき（作った・閉じる間際）は画面で包み、すぐ書き始める
  // （別のスレッドの返事を待つと、閉じるまでに書き終わらない）。保存は 1 つずつ順に（古いものが後から上書きしない）
  let chain = Promise.resolve();
  const write = ({urgent = true} = {}) => {
    const bytes = local_.db.export();
    chain = chain.then(async () => {
      try {
        const b64 = urgent ? toB64(sealBlob(keys.enc, bytes, LOCAL_DB)) : await sealB64(keys.enc, bytes, LOCAL_DB);
        await store.putB64(LOCAL_DB, b64);
        localStorage.setItem(LOCAL_META, JSON.stringify({base, at: new Date().toISOString()}));
        cloudApi.later(); // しばらくしたらドライブへ送る（行ごとの変更はすぐ、写しは 1 分ほどして）
      } catch (e) {
        console.warn('iPad のデータを保存できませんでした', e);
      }
    });
    return chain;
  };
  const pacer = createSavePacer({write});
  for (const [type, kind] of [
    ['pointerdown', 'down'],
    ['pointermove', 'move'],
    ['pointerup', 'up'],
    ['pointercancel', 'up']
  ])
    document.addEventListener(
      type,
      (e) => {
        if (kind !== 'move' || e.buttons) pacer.input(kind); // 浮かせたペン（ホバー）は数えない
      },
      {capture: true, passive: true}
    );
  /** now：すぐ残す（ノート・フォルダ・資料を作ったなど）。ふだんは少しまとめて（書き込みのたび） */
  const save = ({now = false} = {}) => pacer.save({now});
  // アプリを閉じる・ほかのアプリへ移るとき：待っている保存をすぐ書く
  const flush = () => pacer.flush();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  window.addEventListener('pagehide', flush);
  // iOS のアプリが後ろへ回る（ホームへ戻る・ほかのアプリ）：WebView の知らせより早く来ることがある
  window.Capacitor?.Plugins?.App?.addListener?.('appStateChange', (st) => {
    if (!st?.isActive) flush();
  });
  window.Capacitor?.Plugins?.App?.addListener?.('pause', flush);
  // ---- ドライブへ送る（docs/SYNC.md §11）：パソコンの送り出し（main/cloud/sync.js）をそのまま、この iPad の中で動かす ----
  let from = manifest; // この iPad のデータが始まった目録（読み込んだもの・最後に送ったもの。docs/SYNC.md §14）
  const cloudApi = iPadCloud({
    db: local_.db,
    repo: local_.repo,
    from: () => from,
    onPushed: async (m) => {
      // 送ったものが、この iPad の元になる（次に開くときも iPad で変えたデータベースを使い、読み込みで読み直さない）
      base = m.db?.sha256 ?? base;
      from = m;
      await store.put('manifest', sealJson(deriveKeys(fromB64(cloudState().key)).enc, m, 'manifest'));
      localStorage.setItem(LOCAL_META, JSON.stringify({base, at: new Date().toISOString()}));
    }
  });
  local_.ctx.cloud = cloudApi;
  local_.ctx.lite?.flush(); // 前に渡せなかった購入を渡す
  local_.ctx.onInkText = () => save(); // 読み取った手書きの文字を残す（shared/ink-text.js）
  // 課題の締め切りの知らせ（前の日の夜と当日の朝）と、授業が終わるころの出席の知らせを iOS に預ける（task-notify.js）
  const notifyPlugin = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins?.LocalNotifications : null;
  const taskNotify = createPadTaskNotify({
    repo: local_.repo,
    plugin: notifyPlugin ?? null,
    log: (m) => console.warn(m)
  });
  local_.ctx.onTasksChanged = () => taskNotify.refresh();
  local_.ctx.onAttendanceChanged = () => taskNotify.refresh();
  setTimeout(() => taskNotify.refresh(), 2000);
  setInterval(() => document.visibilityState !== 'hidden' && taskNotify.refresh(), 5 * 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') taskNotify.refresh();
  });
  // 知らせを押して開いた：ホーム（締め切りのカード・今日の出席）へ
  notifyPlugin?.addListener?.('localNotificationActionPerformed', (a) => {
    if (['task', 'attendance'].includes(a?.notification?.extra?.kind)) location.hash = '#/';
  });
  const {repo} = local_;
  for (const [id, f] of Object.entries(manifest?.materials ?? {})) {
    const m = repo.get('material', id);
    if (!m?.path) continue;
    vfs.mount(m.path, () => readBlob(f.name), f.size);
    if (m.base_sha256)
      vfs.mount(originalPath('/app/userData/originals', m.base_sha256), () => readBlob(f.name), f.size);
  }
  for (const [rel, f] of Object.entries(manifest?.files ?? {}))
    vfs.mount(`/app/userData/${rel}`, () => readBlob(f.name), f.size);
  // iPad で書いたファイル（取り込んだ資料・ノート・写真など）：前に残したものを置き、書いたら残す
  await keepLocalFiles(keys);
  // ---- 行ごとの変更の受け渡し（docs/SYNC.md §16）：パソコンで書いたものが、だいたい 15 秒ごとに届く ----
  cloudApi.attachRelay({
    db: local_.db,
    device: deviceName(),
    from: () => from,
    localValues: (t, row, change) => {
      if (t === 'course') return row.kind === 'folder' ? {dir: `${local_.ctx.rootDir()}/${row.folder_name}`} : {};
      if (t !== 'material') return {};
      const course = repo.get('course', row.course_id);
      // 自分のフォルダ：送った端末と同じ付箋（下のフォルダ）に置く
      const rel = relParts(change?.rel);
      if (course?.kind === 'folder' && course.dir && rel) return {path: [course.dir, ...rel].join('/')};
      const term = course && repo.get('term', course.term_id);
      const round = row.round_id ? repo.get('round', row.round_id) : null;
      const dir = course && term ? local_.ctx.files.placeDir(term, course, round) : `${local_.ctx.rootDir()}/iPad`;
      return {path: `${dir}/${row.name}`};
    },
    readFile: async (m) =>
      /\.pdf$/i.test(m.path) ? (await readBase(m, '/app/userData/originals')).bytes : fsp.readFile(m.path),
    hasFile: async (m) => !!vfs.stat(m.path),
    placeFile: async (m, bytes) => vfs.write(m.path, bytes), // 書いたものは keepLocalFiles が iPad に残す
    onRemote: (r) => {
      // ほかの端末で消したノート：この iPad のファイルも消す（残すと、自分のフォルダの読み直しでまた出てくる）
      for (const file of removedNoteFiles(local_.db, r.touched)) fsp.rm(file, {force: true}).catch(() => {});
      // ほかの端末で名前を変えたノート：この iPad のファイルの名前もそろえる
      renameNoteFiles(r.touched, {
        exists: async (p) => !!vfs.stat(p),
        list: (dir) => fsp.readdir(dir).catch(() => []),
        rename: (a, b) => fsp.rename(a, b),
        setPath: (id, file) => repo.updateMaterial(id, {path: file})
      })
        .then((n) => n && save())
        .catch((e) => console.warn('ノートのファイルの名前をそろえられませんでした', e.message));
      save();
      let state = false;
      const shas = new Set();
      for (const x of r.touched)
        if (x.t === 'annotation' || x.t === 'bookmark') {
          if (x.row?.sha256) shas.add(x.row.sha256);
        } else state = true;
      if (state) tapPad('state.changed', {});
      // ほかの端末で書いたペンの線：手書きの文字を読み直す
      if (r.touched.some((x) => x.t === 'annotation')) local_.ctx.inkText?.kick();
      for (const sha of shas)
        for (const m of local_.db.prepare('SELECT id FROM material WHERE sha256 = ? OR base_sha256 = ?').all(sha, sha))
          tapPad('annotations.changed', {materialId: m.id, all: true});
    },
    onSent: () => save()
  });
  // 画面への知らせ（パソコンと同じ画面の知らせの待ち）
  const hub = createPadHub();
  setPadTap((ch, payload, except) => hub.push(ch, payload, except));
  const pad = createPadApi({
    handlers: local_.handlers,
    ctx: local_.ctx,
    repo,
    hub,
    remote: false, // この iPad の中で動かす（バックアップの読み込みも、この iPad のデータに対して使える）
    log: (m) => console.info(m)
  });
  return {pad, local: local_, save, notice, manifest};
}

// ---- ドライブへ送る（iPad の設定 → データ の「いま送る」・変えてからしばらくして自動で）----
const PUSH_DELAY = 60_000;
const RELAY_EVERY_MS = 15_000; // 行ごとの変更を受け渡す間隔
const RELAY_NUDGE_MS = 1000; // 書いてから送るまで
const DEVICE_KEY = 'palette.device';
const deviceName = () => {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(4)), (x) => x.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(DEVICE_KEY, id);
  }
  return `iPad-${id}`;
};
const LAST = 'palette.cloud.last'; // 最後に送った結果（設定の画面に出す）

/**
 * ドライブのデータが、この iPad が読み込んだ（送った）あとに変わった：パソコン・ほかの iPad で書いた（docs/SYNC.md §14）。
 * 上書きして消さないように送らない。設定 → データ で、ドライブから読み込み直すか、この iPad のもので置き換えるかを選ぶ
 */
export const DRIVE_CHANGED =
  'この iPad で読み込んだあとに、パソコン（またはほかの iPad）でサーバーのデータが変わっています。上書きして消さないように、iPad からは送りません。設定 → データ で、どちらを残すか選んでください';
let warned = false;

function iPadCloud({db, repo, from, onPushed}) {
  let busy = null;
  let timer = null;
  let remote = null; // ログインしたが鍵がないときのサーバーの様子：'ring'（合言葉の鍵がある）・'pc'（鍵なしのデータ）・'empty'
  let ring = null; // サーバーの合言葉の鍵（'ring' のとき）
  let hasData = false; // サーバーに目録がある（パソコン・ほかの iPad が送った）
  // 同期のサーバー（ドライブと同じ形：list・get・put・putText・remove）
  const server = createSyncServer({http, getToken: async () => cloudState().token ?? null});
  const drive = () => server;
  const master = () => {
    const {key} = cloudState();
    if (!key) throw new Error('合言葉を入れていません（設定 → データ）');
    return fromB64(key);
  };
  const record = (last) => localStorage.setItem(LAST, JSON.stringify(last));
  /** サーバーがログインを外した（401）：ログインしていないことにする（ログインの欄を出す。鍵とデータはそのまま） */
  const loggedOut = (e) => {
    if (e?.status !== 401 || !cloudState().token) return;
    saveCloud({token: null});
    localStorage.removeItem(LAST);
  };
  // ---- 行ごとの変更の受け渡し（docs/SYNC.md §16）----
  // 連携して合言葉を入れ、この iPad のデータがドライブの写しから始まっている（読み込んだ・送った）ときだけ受け渡す
  let relayDeps = null;
  let relay = null;
  let relayKey = null;
  let relaying = null;
  let nudge = null;
  let cleaned = 0;
  async function relayOnce() {
    const c = cloudState();
    if (!relayDeps || !c.token || !c.key || !relayDeps.from()) return null;
    if (!relay || relayKey !== c.key) {
      const {db: rdb, device, readFile, hasFile, placeFile, localValues} = relayDeps;
      relay = createRelay({
        db: rdb,
        device,
        drive: drive(),
        keys: deriveKeys(fromB64(c.key)),
        readFile,
        hasFile,
        placeFile,
        localValues,
        log: (m) => console.info(m)
      });
      relayKey = c.key;
    }
    const startedKey = `started:${relay.device}`;
    if (!relayDeps.db.prepare('SELECT v FROM sync_meta WHERE k = ?').get(startedKey)) {
      await relay.startFrom();
      relayDeps.db.prepare('INSERT INTO sync_meta (k, v) VALUES (?, ?)').run(startedKey, new Date().toISOString());
    }
    const sent = await relay.send();
    if (sent.sent) ringPc(); // 同じ Wi-Fi のパソコンに、すぐ読んでもらう（docs/SYNC.md §17）
    const r = await relay.receive();
    if (sent.sent || r.files) relayDeps.onSent?.();
    if (r.touched.length) relayDeps.onRemote?.(r);
    if (Date.now() - cleaned > 6 * 3600 * 1000) {
      cleaned = Date.now();
      await relay.cleanup().catch(() => 0);
    }
    return {sent: sent.sent, received: r.applied};
  }
  // ---- 同じ Wi-Fi の呼び鈴（docs/SYNC.md §17）：パソコンがドライブに置いた LAN の入口へ、知らせる・待つ ----
  let lan = null; // {hosts, port, at}
  let lanRead = 0;
  let lanHost = null; // 届いた入口
  let waiting = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function lanInfo() {
    const c = cloudState();
    if (!c.key || !relay) return null;
    if (Date.now() - lanRead < 5 * 60 * 1000) return lan;
    lanRead = Date.now();
    try {
      const f = (await drive().list()).find((x) => x.name === LAN_NAME);
      lan = f ? openJson(deriveKeys(fromB64(c.key)).enc, await drive().get(f.id), LAN_NAME) : null;
    } catch {
      lan = null;
    }
    return lan;
  }
  /** 入口へ送る（届いた入口を先に試す）。戻り：答えの JSON。どこにも届かなければ null */
  async function lanPost(pathName, purpose, extra = {}) {
    const info = await lanInfo();
    if (!info?.port || !Array.isArray(info.hosts)) return null;
    const c = cloudState();
    const ringKey = deriveKeys(fromB64(c.key)).ring;
    const hosts = [...new Set([lanHost, ...info.hosts].filter(Boolean))];
    for (const h of hosts) {
      if (!/^(10|172|192)\.[0-9.]+$/.test(h)) continue; // LAN の番号だけ
      try {
        const body = JSON.stringify({...signRing(ringKey, {purpose, dev: relay.device}), ...extra});
        const r = await http.send('POST', `http://${h}:${info.port}${pathName}`, {'Content-Type': 'text/plain'}, body);
        if (r.status === 200) {
          lanHost = h;
          return r.json ?? {};
        }
      } catch {
        // 届かない（違う Wi-Fi・パソコンが閉じている）：次の入口へ
      }
    }
    lanHost = null;
    return null;
  }
  const ringPc = () => lanPost('/m/ring', 'ring').catch(() => null);
  /** パソコンが送るのを待ち、送ったらすぐ受ける（開いているあいだ。届かなければ、しばらくしてから試す） */
  async function waitLoop() {
    if (waiting) return;
    waiting = true;
    let after = 0;
    try {
      for (;;) {
        if (document.visibilityState === 'hidden' || !relay) {
          await sleep(3000);
          continue;
        }
        const r = await lanPost('/m/ring/wait', 'wait', {after}).catch(() => null);
        if (!r || !Number.isFinite(r.v)) {
          await sleep(30_000);
          continue;
        }
        if (r.v !== after) {
          after = r.v;
          relayNow();
        }
      }
    } finally {
      waiting = false;
    }
  }
  /**
   * ほかの端末（パソコン）と行ごとに受け渡している（その端末の変更を見た）。このときは写しを送らない（v0.30.2）：
   * 写しはパソコンが送る。iPad が送ると、パソコンは「iPad のデータを取り込みますか」で止まっていた
   */
  const relayingWithOthers = () =>
    !!relay && !!relayDeps?.db.prepare("SELECT 1 AS x FROM sync_meta WHERE k LIKE 'cur:%' LIMIT 1").get();
  const relayNow = () =>
    (relaying ??= relayOnce()
      .catch((e) => {
        console.warn('変更を受け渡せませんでした', e.message);
        loggedOut(e);
        return null;
      })
      .finally(() => {
        relaying = null;
      }));
  /** ドライブに合言葉の鍵があるか・データだけがあるか・空か */
  async function probe() {
    const list = await drive().list();
    const f = list.find((x) => x.name === KEYRING);
    ring = f ? readKeyringBytes(await drive().get(f.id)) : null;
    hasData = list.some((x) => x.name === 'manifest');
    remote = f ? 'ring' : hasData ? 'pc' : 'empty';
    return remote;
  }
  const api = {
    /** 行ごとの変更の受け渡しを始める（boot が渡す）。開いているあいだ 15 秒ごと */
    attachRelay(deps) {
      relayDeps = deps;
      setInterval(() => {
        if (document.visibilityState !== 'hidden') relayNow();
      }, RELAY_EVERY_MS);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') relayNow(); // ほかのアプリから戻った：すぐ受ける
      });
      setTimeout(relayNow, 3000);
      setTimeout(waitLoop, 5000);
      // すぐ知らせる口（docs/SYNC.md §19）：パソコン・ほかの iPad が送ったら、すぐ受ける
      connectLive({
        getToken: () => cloudState().token ?? null,
        device: deps.device,
        onChange: () =>
          // いま受け渡している最中なら、終わってからもう 1 度（その最中に届いた分を受ける）
          Promise.resolve(relaying)
            .catch(() => null)
            .then(() => relayNow())
      });
    },
    async status() {
      const c = cloudState();
      let last = null;
      try {
        last = JSON.parse(localStorage.getItem(LAST) ?? 'null');
      } catch {
        last = null;
      }
      const linked = !!c.token;
      if (linked && !c.key && !remote) await probe().catch(() => null);
      return {
        ready: true,
        ipad: true,
        linked,
        locked: linked && !c.key && remote === 'ring', // ドライブに合言葉の鍵がある：合言葉を入れる
        empty: linked && !c.key && remote === 'empty', // ドライブが空：合言葉を決めて始める
        pcNoRing: linked && !c.key && remote === 'pc', // パソコンのデータだけ（合言葉がまだ）：パソコンで決めてもらう
        passphrase: !!c.key,
        email: c.email ?? null,
        linkedAt: null,
        last: linked ? last : null,
        busy: !!busy,
        fingerprint: c.fp ?? null,
        pulled: !!c.pulledAt // ドライブから読み込んだことがある
      };
    },
    /**
     * メールアドレスと合言葉でログインする（create：アカウントがなければ作る。なければ {unknown: true}）。
     * サーバーに合言葉の鍵があれば同じ合言葉で開く（開けなければ {needPassphrase}）。なければ、この iPad の鍵を
     * 合言葉で包んで置き、この iPad から始める。戻り：{ok, created, hasData（サーバーにデータがある）}
     */
    async link({email, passphrase, create = false} = {}) {
      const bad = emailProblem(email);
      if (bad) throw new Error(bad);
      if (create) {
        const weak = passphraseProblem(passphrase);
        if (weak) throw new Error(weak);
      }
      email = normalizeEmail(email);
      let r;
      try {
        r = await server.login(email, await authKey(email, passphrase), {create});
      } catch (e) {
        if (e.unknown) return {ok: false, unknown: true, email};
        throw e;
      }
      saveCloud({token: r.token, email});
      const kind = await probe();
      const c = cloudState();
      if (kind === 'ring') {
        if (!c.key || fingerprint(fromB64(c.key)) !== ring.fp) {
          try {
            const key = await openKeyring(ring, passphrase);
            saveCloud({key: toB64(key), fp: fingerprint(key)});
          } catch {
            return {ok: true, created: r.created, needPassphrase: true}; // 鍵の合言葉がログインと違う（前の版）
          }
        }
      } else {
        // サーバーに鍵がない（新しいアカウント）：この iPad の中の鍵をそのまま使い、合言葉で包んで置く
        const key = c.key ? fromB64(c.key) : localMaster();
        const k = await makeKeyring(key, passphrase, {device: 'iPad'});
        await server.putText(KEYRING, new TextDecoder().decode(keyringBytes(k)), null);
        saveCloud({key: toB64(key), fp: fingerprint(key)});
        api.later();
      }
      remote = null;
      return {ok: true, created: r.created, hasData: kind === 'ring' && hasData};
    },
    /** ドライブの合言葉の鍵を開く（パソコン・ほかの iPad で決めたもの） */
    async unlock(passphrase) {
      if (!ring) await probe();
      if (!ring) throw new Error('ドライブに合言葉の鍵がありません');
      const key = await openKeyring(ring, passphrase);
      saveCloud({key: toB64(key), fp: fingerprint(key)});
      remote = null;
      return {ok: true};
    },
    /** 合言葉を変える：鍵を包み直して置き、ログインの合言葉も替える（ほかの端末はログアウトする） */
    async setPassphrase(passphrase) {
      const problem = passphraseProblem(passphrase);
      if (problem) throw new Error(problem);
      const c = cloudState();
      if (!c.token || !c.key) throw new Error('先にログインしてください');
      const key = fromB64(c.key);
      const r = await makeKeyring(key, passphrase, {device: 'iPad'});
      await server.putText(KEYRING, new TextDecoder().decode(keyringBytes(r)), null);
      await server.setAuth(await authKey(c.email, passphrase));
      return {ok: true};
    },
    /**
     * ドライブから読み込む（パソコン・ほかの iPad のデータでこの iPad を置き換える）。読み込んだら開き直す。
     * onProgress({done, total, bytes})
     */
    async pull({onProgress = () => {}} = {}) {
      await busy?.catch(() => {});
      const r = await pull({drive: drive(), store, master: master(), onProgress});
      // この iPad で変えたデータベースは使わない（次に開くとき、読み込んだデータベースを開く）
      await store.remove(LOCAL_DB);
      localStorage.removeItem(LOCAL_META);
      localStorage.removeItem(LAST);
      saveCloud({pulledAt: new Date().toISOString()});
      return {ok: true, materials: r.materials, bytes: r.bytes};
    },
    /** ログアウト：この iPad のデータと鍵はそのまま（あとでログインし直せる） */
    async unlink() {
      await server.logout().catch(() => {});
      saveCloud({token: null, email: null});
      remote = null;
      clearTimeout(timer);
      return {ok: true};
    },
    /** アカウントを消す（サーバーに置いたものもすべて消える。この iPad のデータはそのまま） */
    async deleteAccount() {
      await server.deleteAccount();
      saveCloud({token: null, email: null, pulledAt: null});
      localStorage.removeItem(LAST);
      remote = null;
      clearTimeout(timer);
      return {ok: true};
    },
    /** 使っている量（サーバーに聞く） */
    usage: () => (cloudState().token ? server.me() : null),
    /** ライト：App Store の取引の番号をサーバーに渡す（main/lite.js） */
    linkLite: (transaction) => server.linkLite(transaction),
    /**
     * 送る：行ごとの変更を受け渡してから、写し（目録とデータベース）も送る。写しは、この iPad が読み込んだあとにドライブが
     * 変わっていれば送らない（変更は行ごとに届いているので、知らせない）。force：この iPad のもので置き換える
     */
    async push({force = false} = {}) {
      // 受け渡しの途中なら、終わるのを待ってから新しく始める（途中のものは、いま書いたものを集める前に始まっている）
      if (!force) await relaying?.catch(() => null);
      const moved = force ? null : await relayNow();
      if (moved && relayingWithOthers()) {
        record({at: new Date().toISOString(), ok: true, relay: true});
        return {uploaded: (moved.sent ? 1 : 0) + (moved.received ? 1 : 0), relay: true, skipped: !moved.sent};
      }
      try {
        return await api.pushSnapshot({force});
      } catch (e) {
        if (e.message !== DRIVE_CHANGED || !moved) throw e;
        return {uploaded: (moved.sent ? 1 : 0) + (moved.received ? 1 : 0), relay: true, skipped: !moved.sent};
      }
    },
    /** 写し（目録・データベース・資料）を送る */
    pushSnapshot({force = false} = {}) {
      busy ??= (async () => {
        const at = new Date().toISOString();
        try {
          const pusher = createPusher({
            drive: drive(),
            master: master(),
            exportDb: (file) => fsp.writeFile(file, db.export()),
            materials: () => Object.values(repo.listMaterialsAll()).flat(),
            // パソコンと同じく、PDF は書き込みを描き込む前の元の PDF を送る（main.js の readMaterial。上書き保存の写しがあればそれ）
            readMaterial: async (m) =>
              /\.pdf$/i.test(m.path) ? (await readBase(m, '/app/userData/originals')).bytes : fsp.readFile(m.path),
            userData: '/app/userData',
            device: deviceName(),
            origin: 'ipad',
            // この iPad が読み込んだあとにドライブが変わっていたら送らない（上書きして消さない）
            allow: (prev) => (force || canPush(prev, from()) ? null : DRIVE_CHANGED),
            // どの目録から始めたか：パソコンは、自分の中身の印がこれと同じなら何も消さずに取り込める（置き換えるときは今のドライブのもの）
            baseOf: (prev) => {
              const b = force ? prev : from();
              // replace：この iPad のもので置き換えると決めた（パソコンは、受け渡していても取り込むか聞く）
              return b ? {base: b.at, baseContent: b.content ?? null, ...(force ? {replace: true} : {})} : null;
            }
          });
          const r = await pusher.push();
          // 変わったものがなく目録を書かなかったときは、ドライブの目録（時刻）はそのまま
          await onPushed({...r.manifest, at: r.at});
          record({at, ok: true, uploaded: r.uploaded, bytes: r.bytes, removed: r.removed});
          return r;
        } catch (e) {
          loggedOut(e);
          // 行ごとに受け渡しているあいだは、写しを送れないのは困らない（パソコンが送った写しが新しい）
          if (e.message === DRIVE_CHANGED && relay) record({at, ok: true, relay: true});
          else record({at, ok: false, message: e.message, ...(e.message === DRIVE_CHANGED ? {conflict: true} : {})});
          throw e;
        } finally {
          busy = null;
        }
      })();
      return busy;
    },
    /** 変えてからしばらくしたら送る（連携して合言葉を入れていなければ送らない。送れなければ、次に変えたときにまた試す） */
    later() {
      const c = cloudState();
      if (!c.token || !c.key) return;
      clearTimeout(nudge);
      nudge = setTimeout(relayNow, RELAY_NUDGE_MS); // 書いた行は、すぐ送る
      clearTimeout(timer);
      timer = setTimeout(
        () =>
          (relayingWithOthers() ? Promise.resolve() : api.pushSnapshot()).catch((e) => {
            console.warn('ドライブへ写しを送れませんでした', e.message);
            // 行ごとに受け渡していないのに送れないまま書き続けると、どちらかを選ぶときに片方が消える。開いているあいだに 1 度だけ知らせる
            if (e.message === DRIVE_CHANGED && !relay && !warned) {
              warned = true;
              alert(
                'この iPad で書いたものを、ドライブへ送れていません。この iPad で読み込んだあとに、パソコン（またはほかの iPad）でも書いたためです。設定 → データ で、ドライブから読み込み直す（この iPad で書いたものは消える）か、この iPad のもので置き換える（パソコンで書いたものは消える）かを選んでください。'
              );
            }
          }),
        PUSH_DELAY
      );
    },
    /** ドライブのデータを、この iPad のもので置き換える（設定 → データ で選んだとき） */
    async replace() {
      await busy?.catch(() => {});
      return api.pushSnapshot({force: true});
    }
  };
  return api;
}

// ---- データベースの作り（マイグレーション。iPad で新しく始める・アプリがデータより新しいとき）----
const MIG_DIR = '/app/migrations';
async function migrateLocal(db) {
  const list = await (await fetch('/m/p/src/local/migrations.json')).json();
  for (const {name, sql} of list) vfs.write(`${MIG_DIR}/${name}`, new TextEncoder().encode(sql), {quiet: true});
  const {migrate} = await import('../main/db/db.js');
  return migrate(db, MIG_DIR);
}

// ---- iPad で書いたファイルを残す（暗号化して Data/drive/ に。一覧は local-files）----
export const LOCAL_FILES = 'local-files';
const TMP = /^\/app\/(tmp|migrations)\//;
async function keepLocalFiles(keys) {
  const enc = new TextEncoder();
  const list = await store.get(LOCAL_FILES);
  const index = list ? JSON.parse(new TextDecoder().decode(openBlob(keys.enc, list, LOCAL_FILES))) : {};
  const nameOf = (p) => {
    const h = sha256(enc.encode(p)).slice(0, 16);
    return `w-${Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('')}`;
  };
  for (const [p, f] of Object.entries(index))
    vfs.mount(p, async () => openBlob(keys.enc, await store.get(f.name), f.name), f.size);
  let chain = Promise.resolve();
  const saveIndex = () => store.put(LOCAL_FILES, sealBlob(keys.enc, enc.encode(JSON.stringify(index)), LOCAL_FILES));
  vfs.setHooks({
    write(p, bytes) {
      if (TMP.test(p)) return;
      chain = chain
        .then(async () => {
          const name = nameOf(p);
          await store.put(name, sealBlob(keys.enc, bytes, name));
          index[p] = {name, size: bytes.length};
          await saveIndex();
        })
        .catch((e) => console.warn('iPad にファイルを残せませんでした', e));
    },
    remove(p) {
      if (!index[p]) return;
      chain = chain
        .then(async () => {
          const {name} = index[p];
          delete index[p];
          await store.remove(name);
          await saveIndex();
        })
        .catch((e) => console.warn('iPad のファイルを消せませんでした', e));
    }
  });
}

let ready = null;
export const localApp = () => (ready ??= boot());

/** パソコンと話す call と同じ形：pad.status・pad.call・pad.poll */
export async function call(ch, arg = {}) {
  const app = await localApp();
  if (ch === 'hello') return {ok: true};
  if (ch === 'pad.status') return {full: true};
  if (ch === 'pad.poll') return app.pad.poll('local', arg);
  if (ch === 'pad.call') {
    const r = await app.pad.call(arg);
    // 書き込み（注釈・しおりなど）は少しまとめて、作る・消すなどはすぐ残す
    if (/^(annotation|bookmark|pdf\.textStyle)/.test(arg.ch ?? '')) app.save();
    else if (!PAD_QUIET.has(arg.ch) || /^(note|photo)/.test(arg.ch ?? '')) app.save({now: true});
    return r;
  }
  throw new Error('この操作は iPad ではできません');
}
