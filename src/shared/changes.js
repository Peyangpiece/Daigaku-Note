// 行ごとの変更をそろえる（docs/SYNC.md §16）：この端末で変えた行を集め（collect）、ほかの端末で変えた行を当てる（apply）。
// 変更の記録は、データベースのトリガ（migrations/0016_change_log.sql）が取る。node:sqlite と sql.js（sqljs-db.js）の両方で動く。
// - 同じ行を両方で変えたときは、変えた時刻の新しいほうを残す（同じ時刻なら端末の番号の大きいほう）。消したことも同じく
// - ほかの端末から受けた変更を当てている間は記録しない（送り返さない）
// - 端末ごとのもの（資料の置き場所・LMS のログインの状態・この端末だけの設定）は送らず、当てるときも上書きしない
// 副作用は渡したデータベースだけ

import {uniqueName} from './naming.js';

/** そろえる表と主キー（親が先。当てるときもこの順） */
export const SYNC_TABLES = {
  term: 'id',
  connection: 'id',
  course: 'id',
  round: 'id',
  round_note: 'round_id',
  material: 'id',
  annotation: 'id',
  ink_text: 'id',
  task: 'id',
  attendance: 'id',
  study_time: 'id',
  bookmark: 'id',
  quiz: 'id',
  question: 'id',
  attempt: 'id',
  srs: 'question_id',
  skin_template: 'id',
  sticker: 'id',
  settings: 'key'
};
/** 端末ごとの列（送らない。当てるときは、この端末の値を残す）：資料の置き場所・自分のフォルダの場所・LMS のログインの状態 */
export const LOCAL_COLUMNS = {material: ['path'], course: ['dir'], connection: ['session_json']};
/** この端末だけの設定（送らない。docs/SYNC.md §12 と同じ） */
export const DEVICE_SETTINGS = [
  'storage.',
  'cloud.',
  'folder.',
  'import.',
  'mobile.',
  'lms.',
  'sync.',
  'scheduler.',
  'setup.',
  'quiz.cli',
  'quiz.engine'
];
export const deviceSetting = (key) => DEVICE_SETTINGS.some((p) => String(key).startsWith(p));

const meta = (db, k) => db.prepare('SELECT v FROM sync_meta WHERE k = ?').get(k)?.v ?? null;
const setMeta = (db, k, v) =>
  v == null
    ? db.prepare('DELETE FROM sync_meta WHERE k = ?').run(k)
    : db.prepare('INSERT INTO sync_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);

/** この端末の番号（記録に付ける。初めてなら作る）。番号はどの端末でも重ならない乱数 */
export function deviceId(db, make = () => crypto.randomUUID()) {
  let id = meta(db, 'device');
  if (!id) {
    id = make();
    setMeta(db, 'device', id);
  }
  return id;
}

const strip = (tbl, row) => {
  const out = {...row};
  for (const c of LOCAL_COLUMNS[tbl] ?? []) delete out[c];
  return out;
};

/**
 * この端末で変えた行を集める（記録の番号 since より後）。同じ行は最後の 1 つにまとめ、行は今の中身を読む（消えていれば d）。
 * 戻り：{upto, changes: [{t, k, op: 'u'|'d', at, dev, row?}]}（upto：集めた最後の番号）
 */
export function collect(db, since = 0, {limit = 5000} = {}) {
  const dev = deviceId(db);
  const rows = db
    .prepare('SELECT seq, tbl, pk, op, at FROM change_log WHERE seq > ? ORDER BY seq LIMIT ?')
    .all(since, limit);
  const upto = rows.length ? rows.at(-1).seq : since;
  const last = new Map();
  for (const r of rows) last.set(`${r.tbl}\u0000${r.pk}`, r);
  const changes = [];
  for (const r of last.values()) {
    const pk = SYNC_TABLES[r.tbl];
    if (!pk) continue;
    if (r.tbl === 'settings' && deviceSetting(r.pk)) continue;
    const clock = db.prepare('SELECT at, dev FROM row_clock WHERE tbl = ? AND pk = ?').get(r.tbl, r.pk);
    const row = db.prepare(`SELECT * FROM ${r.tbl} WHERE ${pk} = ?`).get(r.pk);
    const at = clock?.at ?? r.at;
    if (row) {
      const c = {t: r.tbl, k: r.pk, op: 'u', at, dev: clock?.dev ?? dev, row: strip(r.tbl, row)};
      const rel = r.tbl === 'material' ? folderRel(db, row) : null;
      if (rel) c.rel = rel;
      changes.push(c);
    } else changes.push({t: r.tbl, k: r.pk, op: 'd', at, dev: clock?.dev ?? dev});
  }
  // 親を先に（当てる側が外部キーを満たしやすい順）
  const order = Object.keys(SYNC_TABLES);
  changes.sort((a, b) => order.indexOf(a.t) - order.indexOf(b.t));
  return {upto, changes};
}

/**
 * 自分のフォルダの資料の、フォルダの中での場所（「付箋/ノート.pdf」。区切りは /）。置き場所そのもの（path）は端末ごとなので送らず、
 * これを送る。受けた端末は、自分のフォルダの場所の下の同じ所に置く（v0.30.4。前はフォルダの直下に置き、付箋が変わっていた）
 */
function folderRel(db, row) {
  if (!row.path || !row.course_id) return null;
  const c = db.prepare('SELECT kind, dir FROM course WHERE id = ?').get(row.course_id);
  if (c?.kind !== 'folder' || !c.dir) return null;
  const norm = (x) => String(x).replace(/\\/g, '/').replace(/\/+$/, '');
  const dir = norm(c.dir);
  const p = norm(row.path);
  return p.startsWith(`${dir}/`) ? p.slice(dir.length + 1) : null;
}

/** 受けた場所（folderRel）を、フォルダの中の安全な道の区切りにする（.. や空の区切りは捨てる）。戻り：区切りの配列か null */
export function relParts(rel) {
  const parts = String(rel ?? '')
    .split('/')
    .filter((x) => x && x !== '.' && x !== '..');
  return parts.length ? parts : null;
}

/** 送り終えた記録を消す（番号 upto まで） */
export function prune(db, upto) {
  db.prepare('DELETE FROM change_log WHERE seq <= ?').run(upto);
}

/**
 * a が b より新しいか（時刻、同じなら端末の番号で決める）。同じ端末の変更は書いた順に届くので、時刻が同じなら新しいとみなす
 * （Windows は時計の刻みが粗く、続けて書いた変更が同じ時刻になる）
 */
const newer = (a, b) => {
  const da = String(a.dev ?? '');
  const db = String(b.dev ?? '');
  return a.at > b.at || (a.at === b.at && (da === db || da > db));
};

/** 取っておいた変更の印（sync_meta の k の頭。PARK + 表 + ':' + 主キー） */
export const PARK = 'park:';
const parkable = (c) => typeof c?.t === 'string' && /^[a-z_][a-z0-9_]*$/.test(c.t) && typeof c.k === 'string' && !!c.at;

/** 当てきれなかった変更を取っておく。同じ行の古いものは新しいもので置き換える */
function park(db, c) {
  const k = `${PARK}${c.t}:${c.k}`;
  const old = db.prepare('SELECT v FROM sync_meta WHERE k = ?').get(k)?.v;
  if (old) {
    try {
      if (!newer(c, JSON.parse(old))) return;
    } catch {
      // 壊れた控えは置き換える
    }
  }
  setMeta(db, k, JSON.stringify(c));
}

/**
 * 版を上げて表・列が分かるようになった、取っておいた変更を当てる（v0.32.11）。前は知らない表・列の変更を捨てていたので、
 * 古い版の端末が受けたあとで版を上げても、その変更は届かないままだった。
 * - 知らない表：ふつうに当てる（あとでこの端末か別の端末が変えていれば、新しいほうを残す）
 * - 知らない列：その行をそのあと誰も変えていなければ（時刻が同じ）、残りの列を当てる。変えていれば、新しいほうのままにする
 * 戻り：{applied, kept}（kept：まだ分からないので取っておくもの）
 */
export function replayParked(db, {localValues = () => ({})} = {}) {
  const out = {applied: 0, kept: 0};
  const rows = db.prepare('SELECT k, v FROM sync_meta WHERE k LIKE ?').all(`${PARK}%`);
  for (const {k, v} of rows) {
    let c = null;
    try {
      c = JSON.parse(v);
    } catch {
      c = null;
    }
    const pk = c && SYNC_TABLES[c.t];
    if (!pk) {
      if (c && parkable(c)) out.kept++;
      else setMeta(db, k, null);
      continue;
    }
    const known = columnsOf(db, c.t, true);
    const local = LOCAL_COLUMNS[c.t] ?? [];
    const cols = Object.keys(c.row ?? {}).filter((x) => !local.includes(x));
    if (c.op !== 'd' && cols.some((x) => !known.has(x))) {
      out.kept++; // まだ知らない列がある（版がまだ古い）
      continue;
    }
    setMeta(db, k, null);
    const clock = db.prepare('SELECT at, dev FROM row_clock WHERE tbl = ? AND pk = ?').get(c.t, c.k);
    if (!clock || (newer(c, clock) && !(clock.at === c.at && String(clock.dev ?? '') === String(c.dev ?? '')))) {
      out.applied += apply(db, [c], {localValues}).applied;
      continue;
    }
    // 分かる列は当ててある：そのあと誰も変えていなければ、残りの列を当てる
    if (c.op === 'd' || clock.at !== c.at || String(clock.dev ?? '') !== String(c.dev ?? '')) continue;
    const exists = db.prepare(`SELECT 1 AS x FROM ${c.t} WHERE ${pk} = ?`).get(c.k);
    const set = cols.filter((x) => x !== pk);
    if (!exists || !set.length) continue;
    setMeta(db, 'applying', '1');
    try {
      db.prepare(`UPDATE ${c.t} SET ${set.map((x) => `${x} = ?`).join(', ')} WHERE ${pk} = ?`).run(
        ...set.map((x) => c.row[x]),
        c.k
      );
      out.applied++;
    } catch {
      // 入れられない（重なりなど）：この端末のものを残す
    } finally {
      setMeta(db, 'applying', null);
    }
  }
  return out;
}

const COLS = new WeakMap(); // データベース → (表 → 列の名前)。1 回だけ読む（版を上げたあとは fresh で読み直す）
function columnsOf(db, tbl, fresh = false) {
  let cols = COLS.get(db);
  if (!cols) COLS.set(db, (cols = new Map()));
  if (fresh || !cols.has(tbl))
    cols.set(
      tbl,
      new Set(
        db
          .prepare(`PRAGMA table_info(${tbl})`)
          .all()
          .map((c) => c.name)
      )
    );
  return cols.get(tbl);
}

/**
 * ほかの端末で変えた行を当てる。localValues(t, row)：新しく入れる行の、端末ごとの列の値（資料の置き場所など）。
 * 戻り：{applied, skipped, conflicts: [{t, k, message}]}。
 * 外部キーは当てている間だけ止める（親と子の順が前後しても入れられる）。重なり（UNIQUE）で入れられない行は、この端末のものを残す
 */
export function apply(db, changes, {localValues = () => ({})} = {}) {
  const result = {applied: 0, skipped: 0, parked: 0, conflicts: [], touched: []};
  if (!changes?.length) return result;
  const fk = db.prepare('PRAGMA foreign_keys').get()?.foreign_keys;
  db.exec('PRAGMA foreign_keys=OFF');
  setMeta(db, 'applying', '1');
  try {
    db.exec('BEGIN');
    try {
      for (const c of changes) {
        const pk = SYNC_TABLES[c.t];
        if (!pk || typeof c.k !== 'string' || !c.at) {
          // 新しい版の端末から届いた、この版の知らない表：捨てずに取っておき、版を上げたあとで当てる（replayParked）
          if (!pk && parkable(c)) {
            park(db, c);
            result.parked++;
          }
          result.skipped++;
          continue;
        }
        if (c.t === 'settings' && deviceSetting(c.k)) {
          result.skipped++;
          continue;
        }
        const clock = db.prepare('SELECT at, dev FROM row_clock WHERE tbl = ? AND pk = ?').get(c.t, c.k);
        if (clock && !newer(c, clock)) {
          result.skipped++;
          continue;
        }
        db.exec('SAVEPOINT one');
        try {
          let touchedRow = null; // 画面に知らせるための行（消したものは消す前の行）
          if (c.op === 'd') {
            touchedRow = db.prepare(`SELECT * FROM ${c.t} WHERE ${pk} = ?`).get(c.k) ?? null;
            db.prepare(`DELETE FROM ${c.t} WHERE ${pk} = ?`).run(c.k);
          } else {
            const known = columnsOf(db, c.t);
            const local = LOCAL_COLUMNS[c.t] ?? [];
            // この版の知らない列（新しい版で足した列）：分かる列だけ当て、変更は取っておく（版を上げたあとで残りの列を当てる）
            if (Object.keys(c.row ?? {}).some((k) => !known.has(k) && !local.includes(k))) {
              park(db, c);
              result.parked++;
            }
            const row = Object.fromEntries(
              Object.entries(c.row ?? {}).filter(([k]) => known.has(k) && !local.includes(k))
            );
            row[pk] = c.k;
            const exists = db.prepare(`SELECT 1 AS x FROM ${c.t} WHERE ${pk} = ?`).get(c.k);
            if (exists) {
              const set = Object.keys(row).filter((k) => k !== pk);
              if (set.length)
                db.prepare(`UPDATE ${c.t} SET ${set.map((k) => `${k} = ?`).join(', ')} WHERE ${pk} = ?`).run(
                  ...set.map((k) => row[k]),
                  c.k
                );
            } else {
              const full = {...localValues(c.t, row, c), ...row};
              const cols = Object.keys(full).filter((k) => known.has(k));
              db.prepare(`INSERT INTO ${c.t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(
                ...cols.map((k) => full[k])
              );
            }
          }
          db.prepare(
            'INSERT INTO row_clock (tbl, pk, at, dev) VALUES (?, ?, ?, ?) ON CONFLICT(tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev'
          ).run(c.t, c.k, c.at, c.dev ?? null);
          db.exec('RELEASE one');
          result.applied++;
          if (c.op !== 'd') touchedRow = db.prepare(`SELECT * FROM ${c.t} WHERE ${pk} = ?`).get(c.k) ?? null;
          result.touched.push({t: c.t, k: c.k, op: c.op, row: touchedRow});
        } catch (e) {
          db.exec('ROLLBACK TO one');
          db.exec('RELEASE one');
          result.conflicts.push({t: c.t, k: c.k, message: e.message});
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  } finally {
    setMeta(db, 'applying', null);
    if (fk) db.exec('PRAGMA foreign_keys=ON');
  }
  return result;
}

/**
 * ほかの端末で消したノートの、この端末のファイル（v0.30.3）：当てた変更（apply の touched）のうち、消したノートの置き場所。
 * ほかの資料が同じ場所を使っていれば除く。受けた端末は、これをゴミ箱へ移す（残すと、自分のフォルダの読み直しでまた出てくる）
 */
export function removedNoteFiles(db, touched) {
  const out = [];
  for (const x of touched ?? []) {
    if (x.t !== 'material' || x.op !== 'd' || x.row?.source !== 'note' || !x.row.path) continue;
    if (db.prepare('SELECT 1 AS x FROM material WHERE path = ?').get(x.row.path)) continue;
    out.push(x.row.path);
  }
  return out;
}

/**
 * ほかの端末で名前を変えたノートの、この端末のファイルの名前もそろえる（v0.32.2）。当てた変更（apply の touched）のうち、
 * 記録の名前（name）と置き場所のファイルの名前が違うノートを、同じフォルダの中で名前を変え、この端末の置き場所（path。送らない列）を直す。
 * 同じ名前のファイルがあれば「(2)」。io：{exists(道), list(フォルダ) → 名前の配列, rename(前, 後), setPath(id, 道)}。戻り：変えた数
 */
export async function renameNoteFiles(touched, io) {
  let n = 0;
  for (const x of touched ?? []) {
    const row = x.row;
    if (x.t !== 'material' || x.op !== 'u' || row?.source !== 'note' || !row.path || !row.name) continue;
    const cut = Math.max(row.path.lastIndexOf('/'), row.path.lastIndexOf('\\'));
    const base = row.path.slice(cut + 1);
    if (base === row.name || /[/\\]/.test(row.name) || !(await io.exists(row.path))) continue;
    const dir = row.path.slice(0, cut);
    const fold = (v) => v.normalize('NFC').toLowerCase();
    const taken = new Set(((await io.list(dir)) ?? []).filter((v) => v !== base).map(fold));
    const to = `${dir}${row.path[cut]}${uniqueName(row.name, (c) => taken.has(fold(c)))}`;
    await io.rename(row.path, to);
    io.setPath(x.k, to);
    n++;
  }
  return n;
}
