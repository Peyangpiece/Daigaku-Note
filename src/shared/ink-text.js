// 手書きの文字（v0.33.0。migrations/0017_ink_text.sql）：ページごとのペンの線を読み取り、文字にして ink_text に残す。
// 資料をまたいで探すとき（main/search.js）に使う。読み取るのは Apple の文字認識（iPad：ipad/ios/App/App/InkText.swift、
// Mac：同じものを使う小さなプログラム native/ink-ocr。main/ink-ocr.js）。読み取れない端末（Windows）は、同期で届いた文字で探す。
// - 線が変わったページだけ読み直す（sig：線の id・更新の時刻・点の並びから作るしるし。どの端末でも同じになる）
// - 線がなくなったページの文字は消す
// - 読み取りに失敗したページは、開いているあいだは読み直さない（毎回失敗して止まらないように）
// node:sqlite と sql.js（iPad）の両方で動く。副作用は渡したデータベースだけ
import {decodePoints} from './ink.js';

/** 1 回に読むページの数（残りは少し間をあけて続ける） */
export const BATCH = 20;
/** 書いてから読み始めるまで（ms）。続けて書いているあいだは読まない */
export const DELAY = 8000;

/** 文字のしるし（FNV-1a 32 ビット・16 進） */
function fnv(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export const inkTextId = (sha256, page) => `${sha256}:${page}`;

/** 線の中身のしるしを覚えておく数の上限（超えたら、いまない線のものを捨てる） */
const CACHE_MAX = 200_000;
/** 中身のしるしを 1 つずつ聞く数の上限（これより多く足りなければ、まとめて 1 回で読む） */
const ONE_BY_ONE = 200;

/** 覚えるときの鍵：id・更新の時刻・中身の長さ（同じミリ秒に書き直した線も、長さが変われば読み直す） */
const key = (r) => `${r.id}@${r.updated_at}@${r.n}`;

/**
 * 線ごとの中身のしるし（`id@更新の時刻@長さ` → fnv(body)）。足りない分だけ中身を読む（v0.37.2。前はページを数えるたびに
 * すべての線の中身を読んでしるしを作り直していた。iPad では画面と同じところで動くので、線の多い人ほど画面が止まり、
 * その間のペンの線が丸ごと出なかった）
 */
function bodySigs(db, rows, cache) {
  const missing = rows.filter((r) => !cache.has(key(r)));
  if (missing.length > ONE_BY_ONE) {
    for (const r of db
      .prepare("SELECT id, updated_at, length(body) AS n, body FROM annotation WHERE kind = 'ink'")
      .all())
      cache.set(key(r), fnv(r.body ?? ''));
  } else {
    const one = missing.length ? db.prepare('SELECT body FROM annotation WHERE id = ?') : null;
    for (const r of missing) cache.set(key(r), fnv(one.get(r.id)?.body ?? ''));
  }
  if (cache.size > CACHE_MAX) {
    const live = new Set(rows.map((r) => key(r)));
    for (const k of cache.keys()) if (!live.has(k)) cache.delete(k);
  }
}

/** 線の並び（ページごとにまとまった順）から、ページとしるしを作る */
function pagesOf(rows, cache) {
  const pages = new Map();
  for (const r of rows) {
    const k = inkTextId(r.sha256, r.page);
    if (!pages.has(k)) pages.set(k, {id: k, sha256: r.sha256, page: r.page, parts: []});
    pages.get(k).parts.push(`${r.id}@${r.updated_at}@${cache.get(key(r))}`);
  }
  return [...pages.values()].map(({parts, ...p}) => ({...p, sig: fnv(parts.join('|'))}));
}

/**
 * ペンの線のあるページ：[{id, sha256, page, sig}]（線の中身は読まない。読むときは pageRows）。
 * sig：線の id・更新の時刻・中身のしるしから作る（どの端末でも同じ）。cache：線ごとの中身のしるし（同じものは作り直さない）
 */
export function inkPages(db, cache = new Map()) {
  const rows = db
    .prepare(
      "SELECT id, sha256, page, updated_at, length(body) AS n FROM annotation WHERE kind = 'ink' ORDER BY sha256, page, id"
    )
    .all();
  bodySigs(db, rows, cache);
  return pagesOf(rows, cache);
}

/** 1 ページのしるし（線がなければ null） */
function pageSig(db, sha256, page, cache) {
  const rows = db
    .prepare(
      "SELECT id, sha256, page, updated_at, length(body) AS n FROM annotation WHERE kind = 'ink' AND sha256 = ? AND page = ? ORDER BY id"
    )
    .all(sha256, page);
  bodySigs(db, rows, cache);
  return pagesOf(rows, cache)[0]?.sig ?? null;
}

/** 1 ページの線（読み取りに渡す。strokesOf） */
export const pageRows = (db, sha256, page) =>
  db
    .prepare("SELECT id, body, style_json FROM annotation WHERE kind = 'ink' AND sha256 = ? AND page = ? ORDER BY id")
    .all(sha256, page);

/** 読み取りに渡す線：[{w: 太さ（pt）, p: [x, y, x, y, …]（PDF の座標）}]。点のない線は除く */
export function strokesOf(rows) {
  const out = [];
  for (const r of rows) {
    const pts = decodePoints(r.body) ?? [];
    if (!pts.length) continue;
    let w = 1;
    try {
      w = Number(JSON.parse(r.style_json ?? '{}')?.width) || 1;
    } catch {
      // 太さが読めなければ 1
    }
    out.push({w, p: pts.flatMap(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10])});
  }
  return out;
}

/**
 * recognize({strokes}) → 読み取った文字（読み取れる端末だけ。なければ読まない）。{available(), run(x)} の形でもよい。
 * onChange()：文字を書いた・消したとき。
 * 戻り：{kick, run, pending}。kick は書いたとき・受けたときに呼ぶ（少し待ってから読む）
 */
export function createInkText({
  db,
  recognize = null,
  log = () => {},
  onChange = () => {},
  delay = DELAY,
  now = () => new Date().toISOString()
}) {
  const failed = new Map(); // ページ → 失敗したときの sig（線が変われば読み直す）
  const sigs = new Map(); // 線ごとの中身のしるし（inkPages）
  let timer = null,
    running = null;
  const can = () => (typeof recognize === 'function' ? true : !!recognize?.available?.());
  const call = (x) => (typeof recognize === 'function' ? recognize(x) : recognize.run(x));

  /** 読み直すページ（線が変わった・まだ読んでいない）と、線がなくなって消す文字 */
  function todo() {
    const have = new Map(
      db
        .prepare('SELECT id, sig FROM ink_text')
        .all()
        .map((r) => [r.id, r.sig])
    );
    const pages = inkPages(db, sigs);
    const live = new Set(pages.map((p) => p.id));
    return {
      read: pages.filter((p) => have.get(p.id) !== p.sig && failed.get(p.id) !== p.sig),
      gone: [...have.keys()].filter((id) => !live.has(id))
    };
  }

  async function run() {
    if (!can()) return {read: 0, removed: 0, more: false};
    const {read, gone} = todo();
    for (const id of gone) db.prepare('DELETE FROM ink_text WHERE id = ?').run(id);
    let n = 0;
    for (const p of read.slice(0, BATCH)) {
      let text;
      try {
        text = String((await call({strokes: strokesOf(pageRows(db, p.sha256, p.page))})) ?? '').trim();
      } catch (e) {
        failed.set(p.id, p.sig);
        log(`ink-text: 手書きを読み取れませんでした（${p.id}）：${e.message}`);
        continue;
      }
      // 読んでいるあいだに線が変わっていたら、次に読み直す（古い文字を新しいしるしで残さない）
      if (pageSig(db, p.sha256, p.page, sigs) !== p.sig) continue;
      db.prepare(
        `INSERT INTO ink_text (id, sha256, page, sig, body, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET sig = excluded.sig, body = excluded.body, updated_at = excluded.updated_at`
      ).run(p.id, p.sha256, p.page, p.sig, text, now());
      n++;
    }
    if (n || gone.length) onChange(); // iPad：データベースを残す（src/local/client.js）
    return {read: n, removed: gone.length, more: read.length > BATCH};
  }

  const api = {
    /** 読み直すページの数（読み取れない端末では 0） */
    pending: () => (can() ? todo().read.length : 0),
    /** すぐ読む（読んでいる最中なら、それを待つ）。残りがあれば少しあとに続ける */
    run: () =>
      (running ??= run()
        .then((r) => {
          if (r.more) api.kick();
          return r;
        })
        .catch((e) => {
          log(`ink-text: ${e.message}`);
          return {read: 0, removed: 0, more: false};
        })
        .finally(() => (running = null))),
    /** 書いた・受けた：少し待ってから読む（続けて書いているあいだは待ち直す） */
    kick() {
      if (!can()) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        api.run();
      }, delay);
      timer?.unref?.();
    },
    stop: () => clearTimeout(timer)
  };
  return api;
}
