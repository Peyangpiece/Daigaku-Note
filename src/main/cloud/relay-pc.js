// パソコンで行ごとの変更を受け渡すための部品（docs/SYNC.md §16。createCloud の relayDeps）：
// 端末の番号（userData/device-id。データベースの外に置き、ほかの端末の写しを取り込んでも変わらない）・資料の中身の読み書き・
// 受けた資料の置き場所（資料の保存先の授業・回のフォルダ）・受けたときに画面へ知らせる
import {promises as fsp, readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {randomUUID, createHash} from 'node:crypto';
import path from 'node:path';
import {readBase} from '../pdf-save.js';
import {relParts, removedNoteFiles, renameNoteFiles} from '../../shared/changes.js';

/** この端末の番号（初めてなら作って覚える） */
export function pcDeviceId(userData) {
  const file = path.join(userData, 'device-id');
  try {
    const id = readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f-]{20,64}$/.test(id)) return id;
  } catch {
    // まだない
  }
  const id = randomUUID();
  mkdirSync(userData, {recursive: true});
  writeFileSync(file, id);
  return id;
}

/**
 * ctx：{db, repo, files（FileManager）, rootDir(), notifyOthers(frame, ch, payload)}。戻り：createCloud の relayDeps
 */
export function pcRelayDeps({ctx, userData, log = () => {}}) {
  const {repo} = ctx;
  const exists = (p) =>
    fsp
      .stat(p)
      .then((st) => st.isFile())
      .catch(() => false);
  /** 受けた行の置き場所：資料は授業・回のフォルダ、自分のフォルダ（iPad で作ったもの）は保存先の iPad の下 */
  const localValues = (t, row, change) => {
    if (t === 'course') return row.kind === 'folder' ? {dir: path.join(ctx.rootDir(), 'iPad', row.folder_name)} : {};
    if (t !== 'material') return {};
    const course = repo.get('course', row.course_id);
    // 自分のフォルダ：送った端末と同じ付箋（下のフォルダ）に置く
    const rel = relParts(change?.rel);
    if (course?.kind === 'folder' && course.dir && rel) return {path: path.join(course.dir, ...rel)};
    const term = course && repo.get('term', course.term_id);
    const round = row.round_id ? repo.get('round', row.round_id) : null;
    const dir = course && term ? ctx.files.placeDir(term, course, round) : path.join(ctx.rootDir(), 'iPad');
    return {path: path.join(dir, row.name)};
  };
  return {
    db: ctx.db,
    device: pcDeviceId(userData),
    localValues,
    // PDF は書き込みを描き込む前の元の PDF を送る（目録の送り出しと同じ）
    readFile: async (m) =>
      /\.pdf$/i.test(m.path) ? (await readBase(m, path.join(userData, 'originals'))).bytes : fsp.readFile(m.path),
    hasFile: (m) => exists(m.path),
    /** 受けた中身を置く。同じ名前で中身の違うファイルがあれば、名前を変えて置き、記録の場所も直す */
    placeFile: async (m, bytes, {replace = false} = {}) => {
      const dir = path.dirname(m.path);
      await fsp.mkdir(dir, {recursive: true});
      const hash = createHash('sha256').update(bytes).digest('hex');
      // この資料の古い中身（ほかの端末で中身が変わった）：古いファイルはゴミ箱へ（戻せる）入れ、同じ場所に置き換える。
      // ほかの資料も同じ場所を使っていれば、置き換えずに別の名前で置く
      const shared = ctx.db.prepare('SELECT 1 FROM material WHERE path = ? AND id != ? LIMIT 1').get(m.path, m.id);
      if (replace && !shared && (await exists(m.path))) {
        await ctx.files.trash(m.path).catch(() => fsp.rm(m.path, {force: true}));
        await ctx.files.writeAtomic(m.path, bytes);
        return;
      }
      const {path: file, existed} = await ctx.files.uniquePath(dir, path.basename(m.path), hash);
      if (!existed) await ctx.files.writeAtomic(file, bytes);
      if (file !== m.path) repo.updateMaterial(m.id, {path: file});
    },
    /** 受けたものを画面に知らせる（授業・資料などは読み直し、開いている PDF は書き込みを読み直す） */
    onRemote: (r) => {
      // ほかの端末で消したノート：このパソコンのファイルもゴミ箱へ（ゴミ箱から戻せる）
      for (const file of removedNoteFiles(ctx.db, r.touched))
        exists(file)
          .then((has) => has && ctx.files.trash(file))
          .catch((e) => log(`cloud relay: ノートのファイルを片付けられませんでした：${e.message}`));
      // ほかの端末で名前を変えたノート：このパソコンのファイルの名前もそろえる
      renameNoteFiles(r.touched, {
        exists,
        list: (dir) => fsp.readdir(dir).catch(() => []),
        rename: (a, b) => fsp.rename(a, b),
        setPath: (id, file) => repo.updateMaterial(id, {path: file})
      }).catch((e) => log(`cloud relay: ノートのファイルの名前をそろえられませんでした：${e.message}`));
      const shas = new Set();
      let state = false;
      for (const x of r.touched) {
        if (x.t === 'annotation' || x.t === 'bookmark') {
          if (x.row?.sha256) shas.add(x.row.sha256);
        } else state = true;
      }
      if (state) ctx.notifyOthers(null, 'state.changed', {});
      // ほかの端末で書いたペンの線：手書きの文字を読み直す（shared/ink-text.js）
      if (r.touched.some((x) => x.t === 'annotation')) ctx.inkText?.kick();
      for (const sha of shas)
        for (const m of ctx.db.prepare('SELECT id FROM material WHERE sha256 = ? OR base_sha256 = ?').all(sha, sha))
          ctx.notifyOthers(null, 'annotations.changed', {materialId: m.id, all: true});
      log(`cloud relay: ${r.applied} 件を受けました`);
    }
  };
}
