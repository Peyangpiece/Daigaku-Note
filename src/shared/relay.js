// 行ごとの変更を Google ドライブで受け渡す（docs/SYNC.md §16）。パソコンと iPad の両方で動く（ドライブ・資料の読み書きは渡す）。
// - 送る（send）：この端末で変えた行（changes.js の collect）を 1 つのかたまりにし、暗号化して `c-<端末>-<時刻>` に置く。
//   書いた資料の中身がドライブになければ、目録の送り出しと同じ名前（blobName。中身のハッシュから作る）で置く
// - 受ける（receive）：ほかの端末のかたまりを、前に読んだ所から順に読んで当てる（apply。新しいほうを残す）。
//   新しく来た・中身の変わった資料は、まだこの端末になければ取ってきて置く（placeFile）
// - 片付け（cleanup）：自分のかたまりは 30 日たったら消す（それより長く離れていた端末は、目録とデータベースの写しから始め直す）
// ドライブに置く名前に入るのは、端末の番号（乱数）と時刻だけ。中身は暗号化している
import {apply, collect, deviceId, prune, replayParked} from './changes.js';
import {openJson, sealBlob, sealJson, openBlob} from './vault.js';
import {blobName} from './vault-keys.js';

export const CHANGE_PREFIX = 'c-';
/** 中身の名前と包むこと（その場で。大きな資料ではしばらく止まる） */
export const defaultCrypto = {
  name: (nameKey, bytes) => blobName(nameKey, bytes),
  seal: (encKey, bytes, name) => sealBlob(encKey, bytes, name)
};
const KEEP_MS = 30 * 24 * 3600 * 1000;
const pad = (n, w) => String(n).padStart(w, '0');
/** かたまりの名前：c-<端末>-<時刻（ミリ秒・15 桁）>-<番号>。同じ端末のものは名前の順が書いた順 */
export const changeName = (dev, at, seq) => `${CHANGE_PREFIX}${dev}-${pad(at, 15)}-${pad(seq, 10)}`;
/** 名前 → {dev, at, seq}。かたまりでなければ null */
export function parseChangeName(name) {
  const m = /^c-([0-9a-zA-Z-]+)-(\d{15})-(\d{10})$/.exec(name);
  return m ? {dev: m[1], at: Number(m[2]), seq: Number(m[3])} : null;
}

const meta = (db, k) => db.prepare('SELECT v FROM sync_meta WHERE k = ?').get(k)?.v ?? null;
const delMeta = (db, k) => db.prepare('DELETE FROM sync_meta WHERE k = ?').run(k);
/** 中身を待っている資料の印（sync_meta の k の頭） */
export const PENDING = 'pending:';
const setMeta = (db, k, v) =>
  db.prepare('INSERT INTO sync_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);

/**
 * drive：{list(): [{id, name, size}], get(id): Uint8Array, put(name, bytes, id?): {id}, remove(id)}
 * keys：deriveKeys(鍵)（enc・name）。readFile(material)：資料の中身（PDF は元の PDF）。読めなければ null
 * placeFile(material, bytes, {replace})：受けた資料の中身を、この端末の置き場所に置く（replace が真なら、この資料の古い中身と置き換える）。
 * hasFile(material)：この端末にもうあるか
 * localValues(t, row)：新しく入れる行の、端末ごとの列（資料の置き場所など。changes.js の apply）
 * device：この端末の番号（データベースの外に覚えたもの。ほかの端末の写しを読み込んでも変わらないように、ここで書き直す）
 */
export function createRelay({
  db,
  device = null,
  drive,
  keys,
  readFile = async () => null,
  hasFile = async () => true,
  placeFile = async () => {},
  localValues = () => ({}),
  now = () => Date.now(),
  log = () => {},
  // 中身の名前（ハッシュ）と包むこと。パソコンは別のスレッドで行うもの（main/cloud/crypto-thread.js）を渡す
  crypto = defaultCrypto
}) {
  // 写しを読み込んだあとなら、データベースに入っている端末の番号は写しを作った端末のもの（startFrom で使う）
  const origin0 = meta(db, 'device');
  if (device) setMeta(db, 'device', device);
  const dev = deviceId(db);
  let listed = null; // 1 回の send・receive の中では、ドライブの一覧を 1 度だけ読む
  const list = async () => (listed ??= await drive.list());
  const byName = async () => new Map((await list()).map((f) => [f.name, f]));

  /** 資料の中身をドライブに置く（同じ中身がもうあれば置かない）。戻り：{name, size}。読めなければ null */
  async function putMaterial(row, names) {
    const plain = await readFile(row).catch((e) => {
      log(`relay: 資料を読めませんでした（${row.name}）：${e.message}`);
      return null;
    });
    if (!plain) return null;
    const name = await crypto.name(keys.name, plain);
    if (!names.has(name)) {
      const blob = await crypto.seal(keys.enc, plain, name);
      const r = await drive.put(name, blob);
      names.set(name, {id: r.id, name, size: blob.length});
    }
    return {name, size: plain.length};
  }

  /**
   * 受けた資料の中身を置く。置けなかった（まだドライブにない・通信の失敗）ときは sync_meta に pending:<資料> = 中身の名前 を残す。
   * 待ちの資料は、フォルダの読み直しでゴミ箱の印にしない（folders.js。前は届く前に消したことにし、ほかの端末へも送っていた。v0.32.9）
   */
  async function fetchFile(row, fileName) {
    const key = `${PENDING}${row.id}`;
    // もうあるなら、中身が同じか確かめる（中身の名前は中身から作るので、同じ名前なら同じ中身）。
    // 前はあれば取らなかったので、ほかの端末で中身が変わった資料（ほかのアプリで直した PDF など）が古いままだった（v0.32.11）
    const has = await hasFile(row);
    if (has && (await sameContent(row, fileName))) return void delMeta(db, key);
    const blob = (await byName()).get(fileName);
    if (!blob) {
      log(`relay: 資料の中身がドライブにありません（${row.name}）`);
      return void setMeta(db, key, fileName);
    }
    try {
      await placeFile(row, openBlob(keys.enc, await drive.get(blob.id), fileName), {replace: has});
      delMeta(db, key);
    } catch (e) {
      log(`relay: 資料を置けませんでした（${row.name}）：${e.message}`);
      setMeta(db, key, fileName);
    }
  }

  /** この端末にある資料の中身が、中身の名前 fileName のものと同じか（読めなければ違うとみなして取り直す） */
  async function sameContent(row, fileName) {
    const plain = await Promise.resolve()
      .then(() => readFile(row))
      .catch(() => null);
    return !!plain && (await crypto.name(keys.name, plain)) === fileName;
  }

  const api = {
    device: dev,
    /** この端末の変更を送る。戻り：{sent: 行の数, name?}（変更がなければ sent: 0） */
    async send() {
      listed = null;
      const since = Number(meta(db, 'sent') ?? 0);
      const {upto, changes} = collect(db, since);
      if (!changes.length) {
        if (upto > since) {
          setMeta(db, 'sent', String(upto));
          prune(db, upto);
        }
        return {sent: 0};
      }
      const names = await byName();
      // 資料の中身（書いた・変えた資料で、この端末に中身があるもの）
      for (const c of changes)
        if (c.t === 'material' && c.op === 'u' && c.row?.status === 'ok') {
          const local = db.prepare('SELECT * FROM material WHERE id = ?').get(c.k);
          if (local) c.file = await putMaterial(local, names);
        }
      const name = changeName(dev, now(), upto);
      await drive.put(name, sealJson(keys.enc, {v: 1, dev, upto, changes}, name));
      setMeta(db, 'sent', String(upto));
      prune(db, upto);
      return {sent: changes.length, name};
    },

    /** ほかの端末の変更を受けて当てる。戻り：{applied, files, conflicts, touched} */
    async receive() {
      listed = null;
      const files = (await list())
        .map((f) => ({...f, p: parseChangeName(f.name)}))
        .filter((f) => f.p && f.p.dev !== dev)
        .sort((a, b) => (a.name < b.name ? -1 : 1));
      const out = {applied: 0, files: 0, conflicts: [], touched: []};
      // 新しい版の端末から届き、この版では当てられずに取っておいた変更：版を上げて分かるようになったものを当てる（v0.32.11）
      const replayed = replayParked(db, {localValues});
      out.applied += replayed.applied;
      // 前に置けなかった資料の中身を、置き直す
      for (const {k, v} of db.prepare("SELECT k, v FROM sync_meta WHERE k LIKE 'pending:%'").all()) {
        const row = db.prepare('SELECT * FROM material WHERE id = ?').get(k.slice(PENDING.length));
        if (!row || row.status === 'trashed' || row.status === 'removed') delMeta(db, k);
        else await fetchFile(row, v);
      }
      const stalled = new Set(); // 取れなかった端末：その端末の続きは、次に受けるときに順に読む（飛ばさない。v0.32.8）
      for (const f of files) {
        if (stalled.has(f.p.dev)) continue;
        const cur = meta(db, `cur:${f.p.dev}`);
        if (cur && f.name <= cur) continue;
        let bytes;
        try {
          bytes = await drive.get(f.id);
        } catch (e) {
          // 通信の失敗など：読んだ所を進めない（進めると、そのかたまりの変更が二度と当たらない）
          log(`relay: 変更を取れませんでした（${f.name}）：${e.message}`);
          stalled.add(f.p.dev);
          continue;
        }
        let batch;
        try {
          batch = openJson(keys.enc, bytes, f.name);
        } catch (e) {
          log(`relay: 変更を読めませんでした（${f.name}）：${e.message}`);
          setMeta(db, `cur:${f.p.dev}`, f.name); // 壊れたかたまりで止まり続けない
          continue;
        }
        const r = apply(db, batch.changes ?? [], {localValues});
        // 重なり（同じ名前の授業など）で入れられなかった行は、この端末のものを残す。黙って捨てず、記録に残す（v0.32.9）
        for (const c of r.conflicts) log(`relay: ほかの端末の変更を入れられませんでした（${c.t}：${c.message}）`);
        // 資料の中身：この端末になければ取ってきて置く。置けなかったものは「待ち」に覚え、次に受けるときに置き直す
        for (const c of batch.changes ?? []) {
          if (c.t !== 'material' || c.op !== 'u' || !c.file?.name) continue;
          const row = db.prepare('SELECT * FROM material WHERE id = ?').get(c.k);
          if (!row) continue;
          await fetchFile(row, c.file.name);
        }
        setMeta(db, `cur:${f.p.dev}`, f.name);
        out.applied += r.applied;
        out.files++;
        out.conflicts.push(...r.conflicts);
        out.touched.push(...r.touched);
      }
      return out;
    },

    /** 自分の古いかたまりを消す。戻り：消した数 */
    async cleanup() {
      listed = null;
      let removed = 0;
      for (const f of await list()) {
        const p = parseChangeName(f.name);
        if (p?.dev === dev && now() - p.at > KEEP_MS) {
          await drive.remove(f.id);
          removed++;
        }
      }
      return removed;
    },

    /**
     * 目録とデータベースの写しから始めた（読み込んだ・取り込んだ）ときの区切り：写しに入っているかたまりは読まない。
     * この端末の記録も、写しの前のものは送らない。
     * 写しに入っているのは、写しを作った端末（origin）の送ったところ（sent）までと、その端末が読んだところ（cur:*）まで。
     * それより新しいかたまり（写しのあとで書いたもの）は、ふつうに受けて当てる（前は全部を読んだことにして落としていた。v0.32.8）
     */
    async startFrom() {
      listed = null;
      const nowDev = meta(db, 'device');
      const origin = nowDev && nowDev !== dev ? nowDev : origin0 && origin0 !== dev ? origin0 : null;
      const known = db.prepare("SELECT 1 AS x FROM sync_meta WHERE k LIKE 'cur:%' LIMIT 1").get();
      const sentByOrigin = Number(meta(db, 'sent') ?? 0);
      for (const f of await list()) {
        const p = parseChangeName(f.name);
        if (!p || p.dev === dev) continue;
        // 写しを作った端末のかたまり：送ったところまでは写しに入っている。どの端末の写しかわからず、読んだ所も残っていない
        // ときは、前と同じく、いまあるものを全部読んだことにする
        const inSnapshot = origin ? p.dev === origin && p.seq <= sentByOrigin : !known;
        if (!inSnapshot) continue;
        const cur = meta(db, `cur:${p.dev}`);
        if (!cur || f.name > cur) setMeta(db, `cur:${p.dev}`, f.name);
      }
      if (origin) setMeta(db, 'device', dev);
      const upto = db.prepare('SELECT MAX(seq) AS s FROM change_log').get()?.s ?? 0;
      setMeta(db, 'sent', String(upto));
      prune(db, upto);
    }
  };
  return api;
}
