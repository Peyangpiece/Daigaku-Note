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

/** ペンの線のあるページ：[{id, sha256, page, sig, rows}] */
export function inkPages(db) {
  const pages = new Map();
  for (const r of db
    .prepare(
      "SELECT id, sha256, page, body, style_json, updated_at FROM annotation WHERE kind = 'ink' ORDER BY sha256, page, id"
    )
    .all()) {
    const k = inkTextId(r.sha256, r.page);
    if (!pages.has(k)) pages.set(k, {id: k, sha256: r.sha256, page: r.page, rows: []});
    pages.get(k).rows.push(r);
  }
  for (const p of pages.values())
    p.sig = fnv(p.rows.map((r) => `${r.id}@${r.updated_at}@${fnv(r.body ?? '')}`).join('|'));
  return [...pages.values()];
}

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
    const pages = inkPages(db);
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
        text = String((await call({strokes: strokesOf(p.rows)})) ?? '').trim();
      } catch (e) {
        failed.set(p.id, p.sig);
        log(`ink-text: 手書きを読み取れませんでした（${p.id}）：${e.message}`);
        continue;
      }
      // 読んでいるあいだに線が変わっていたら、次に読み直す（古い文字を新しいしるしで残さない）
      const cur = inkPages(db).find((x) => x.id === p.id);
      if (!cur || cur.sig !== p.sig) continue;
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
