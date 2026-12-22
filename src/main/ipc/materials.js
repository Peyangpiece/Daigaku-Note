// IPC の窓口：資料・同期・自分のフォルダ（material.*・sync.run・folder.*）。index.js が register を呼ぶ（SPEC §12・DESIGN-M0 §4）
import {dialog, shell} from 'electron';
import {promises as fsp} from 'node:fs';
import path from 'node:path';
import {isOpenable, REFETCH} from '../sync/files.js';
import {DELETED_COURSES, deletedKey} from '../sync/engine.js';
import {str, id, bad} from './common.js';
import {createLedger} from '../points-ledger.js';
import {openDialogKeep} from '../mas.js';
import {isOldOffice, officeKind, pdfNameOf} from '../../shared/office.js';

export function register({handle, ctx, repo, jobs, files, log, folders, getWindow}) {
  handle('sync.run', async ({connectionId, courseId, full}) => {
    if (courseId && repo.get('course', id(courseId) ?? bad('この授業は見つかりませんでした'))?.kind === 'folder')
      return folders.scan(courseId);
    const payload = {};
    if (connectionId) payload.connectionId = id(connectionId) ?? bad('接続が不正です');
    if (courseId) payload.courseId = id(courseId) ?? bad('この授業は見つかりませんでした');
    if (full === true) payload.full = true;
    payload.kind = courseId ? 'course' : 'manual';
    return {jobId: jobs.enqueue('sync', payload).id};
  });

  // 見つからなくなった LMS の資料を取り直す（SPEC §7.3）：印を付けて、その授業の全部の回を確かめ直す
  handle('material.refetch', ({materialId}) => {
    const m = repo.get('material', id(materialId) ?? bad('資料が不正です')) ?? bad('資料がありません');
    const course = repo.get('course', m.course_id);
    if (m.status !== 'missing') bad('このファイルはパソコンにあります');
    if (!m.url || !course?.connection_id || course.kind === 'folder')
      bad('LMS から取った資料ではないので、取り直せません');
    const list = repo.getSetting(REFETCH, []) ?? [];
    if (!list.includes(m.id)) repo.setSetting(REFETCH, [...list, m.id].slice(-200));
    return {jobId: jobs.enqueue('sync', {courseId: course.id, full: true, kind: 'course'}).id};
  });

  // 同期の記録（設定 → 授業と資料）：最近の同期ごとに、入った資料と、失敗・知らせ
  handle('sync.history', () => ({runs: repo.syncHistory(10)}));

  handle('material.open', async ({materialId}) => {
    const m = repo.get('material', id(materialId) ?? bad('資料が不正です')) ?? bad('資料がありません');
    if (!isOpenable(m.path)) bad('この種類のファイルはアプリから開きません');
    // ポイント：資料を初めて開いた
    if (!m.read_at) (ctx.ledger ??= createLedger({repo, log: (x) => log.info(x)})).claim('read', m.id);
    repo.updateMaterial(m.id, {read_at: new Date().toISOString()});
    const err = await shell.openPath(m.path);
    return err ? {error: err} : {ok: true};
  });

  // Office のファイル（.docx・.pptx・.xlsx）を PDF にして、いつもの編集画面で書き込めるようにする（v0.46.0。main/office-pdf.js）。
  // PDF は元のファイルと同じ場所（同じ授業・回、自分のフォルダなら同じフォルダ）に「名前.pdf」で足す。元のファイルはそのまま。
  // 一度作ったら覚えておき（設定 office.pdf：{元の id: {pdf, sha}}）、元が変わっていなければ同じ PDF を開く
  handle('material.toPdf', async ({materialId}) => {
    const m = repo.get('material', id(materialId) ?? bad('資料が不正です')) ?? bad('資料がありません');
    if (isOldOffice(m.name))
      bad(
        '古い形式（.doc・.ppt・.xls）は PDF にできません。Office で開いて、新しい形式（.docx・.pptx・.xlsx）で保存し直してください'
      );
    if (!officeKind(m.name)) bad('この種類のファイルは PDF にできません');
    if (m.status !== 'ok') bad('このファイルは見つかりません');
    const links = repo.getSetting('office.pdf', {}) ?? {};
    const prev = links[m.id] ? repo.get('material', links[m.id].pdf) : null;
    if (prev?.status === 'ok' && links[m.id].sha === m.sha256) return {materialId: prev.id, made: false};
    if (!ctx.officePdf)
      bad('この端末では、まだ PDF にできません。パソコンのアプリで一度開くと PDF ができ、同期するとここでも開けます');
    const data = await ctx.officePdf.convert(m.path).catch((e) => bad(`PDF にできませんでした（${e.message}）`));
    const course = repo.get('course', m.course_id) ?? bad('授業がありません');
    const term = repo.get('term', course.term_id) ?? bad('学期がありません');
    const place =
      course.kind === 'folder'
        ? {term, course: {...course, dir: path.dirname(m.path)}, round: folders.roundOf(course)}
        : {term, course, round: m.round_id ? repo.get('round', m.round_id) : null};
    const r = await files.addOwn({...place, name: pdfNameOf(m.name), data, count: false});
    repo.setSetting('office.pdf', {...links, [m.id]: {pdf: r.material.id, sha: m.sha256}});
    log.info(`${m.name} を PDF にしました：${r.material.name}`);
    return {materialId: r.material.id, made: r.result !== 'dup'};
  });

  // ファイルそのものをクリップボードへ（LINE・メール・Finder に貼る）・OS の共有メニュー（Mac）。パソコンだけ（main/share.js）
  handle('material.copyFile', ({materialId}) =>
    ctx.share ? ctx.share.copyFile(id(materialId) ?? bad('資料が不正です')) : bad('この端末ではコピーできません')
  );
  handle('material.share', ({materialId}, e) =>
    ctx.share ? ctx.share.share(id(materialId) ?? bad('資料が不正です'), e?.sender) : bad('この端末では共有できません')
  );

  handle('material.reveal', ({materialId}) => {
    const m = repo.get('material', id(materialId) ?? bad('資料が不正です')) ?? bad('資料がありません');
    shell.showItemInFolder(m.path);
    return {ok: true};
  });

  // 資料を別の回へ移す。roundId が null なら「自分の付箋」へ。すぐ動かす（同期の列に並べると、長い同期のあいだ待たされる）
  handle('material.move', async ({materialId, roundId}) => {
    const m = repo.get('material', id(materialId) ?? bad('資料が不正です')) ?? bad('資料がありません');
    const r =
      roundId === null ? null : (repo.get('round', id(roundId) ?? bad('回が不正です')) ?? bad('回がありません'));
    if (r && r.course_id !== m.course_id) bad('別の授業の回には移せません');
    if (repo.get('course', m.course_id)?.kind === 'folder')
      bad('自分のフォルダの中では移せません（Finder で動かしてください）');
    if ((r?.id ?? null) === m.round_id) return {ok: true};
    if (m.status !== 'ok') bad('ファイルが見つからないため移せません');
    const course = repo.get('course', m.course_id);
    const term = repo.get('term', course.term_id);
    try {
      await files.relocate({term, course, material: m, round: r});
    } catch (e) {
      // パソコンの側でファイルを動かした・消した：ENOENT のままでは分からないので言い換える
      if (e?.code === 'ENOENT')
        bad(
          'ファイルが見つかりません（パソコンで動かしたか、消した可能性があります）。同期し直すか、ファイルを入れ直してください'
        );
      throw e;
    }
    return {ok: true};
  });

  // 自分のファイルを授業に入れる。最初は「自分の付箋」（roundId を渡せばその回）に置く。
  // ファイルの場所はレンダラから受け取らない：「ファイルを追加」はメインで選ぶ窓を開き、ドラッグは中身（バイト列）と名前だけを受け取る
  const MAX_UPLOAD = 300 * 1024 * 1024;

  const placeFor = (courseId, roundId, sub = '') => {
    const course = repo.get('course', id(courseId) ?? bad('この授業は見つかりませんでした')) ?? bad('授業がありません');
    const term = repo.get('term', course.term_id) ?? bad('学期がありません');
    if (course.kind === 'folder') {
      // フォルダの中にコピーする。sub（付箋＝下のフォルダ）があれば、その下のフォルダへ
      const s = str(sub, 1000) ?? '';
      const dir = s ? folders.subPath(course, s) : course.dir;
      if (!s) {
        // 最初の付箋（直下）へ入れるなら、消して隠していた付箋をまた出す
        const hidden = repo.getSetting('folder.rootHidden', {}) ?? {};
        if (hidden[course.id]) {
          delete hidden[course.id];
          repo.setSetting('folder.rootHidden', hidden);
        }
      }
      return {course: {...course, dir}, term, round: folders.roundOf(course)};
    }
    const round = roundId ? (repo.get('round', id(roundId) ?? bad('回が不正です')) ?? bad('回がありません')) : null;
    if (round && round.course_id !== course.id) bad('別の授業の回には入れられません');
    return {course, term, round};
  };

  const addAll = async (place, items) => {
    const out = {added: 0, dup: [], failed: []};
    for (const {name, read} of items) {
      try {
        const r = await files.addOwn({...place, name, data: await read()});
        if (r.result === 'dup') {
          const where = r.material.round_id ? repo.get('round', r.material.round_id) : null;
          out.dup.push({
            name,
            where:
              place.course.kind === 'folder'
                ? 'このフォルダ'
                : where
                  ? where.user_made
                    ? `付箋「${where.title_user || '名前のない付箋'}」`
                    : where.number === 0
                      ? where.title_user || 'その他'
                      : `第${where.number}回`
                  : '「振り分け前」'
          });
        } else out.added++;
      } catch (e) {
        log.warn(`ファイルを入れられませんでした: ${name}（${e.message}）`);
        out.failed.push({name, message: e.message});
      }
    }
    return out;
  };

  handle('material.upload', async ({courseId, roundId = null, sub = ''}) => {
    const place = placeFor(courseId, roundId, sub);
    const r = await dialog.showOpenDialog({
      title: `${place.course.name} に入れるファイル`,
      properties: ['openFile', 'multiSelections']
    });
    if (r.canceled || !r.filePaths.length) return {added: 0, dup: [], failed: [], canceled: true};
    const items = [];
    for (const p of r.filePaths) {
      const st = await fsp.stat(p);
      if (st.size > MAX_UPLOAD) bad(`${path.basename(p)} は大きすぎます（300MB まで）`);
      items.push({name: path.basename(p), read: () => fsp.readFile(p)});
    }
    return addAll(place, items);
  });

  handle('material.uploadData', async ({courseId, roundId = null, sub = '', files: list}) => {
    const place = placeFor(courseId, roundId, sub);
    if (!Array.isArray(list) || !list.length || list.length > 50) bad('ファイルが不正です');
    const items = list.map((f) => {
      const name = str(f?.name, 255) ?? bad('ファイル名が不正です');
      const data =
        f?.data instanceof Uint8Array
          ? f.data
          : f?.data instanceof ArrayBuffer
            ? new Uint8Array(f.data)
            : bad('ファイルの中身が不正です');
      if (data.byteLength > MAX_UPLOAD) bad(`${name} は大きすぎます（300MB まで）`);
      return {name, read: async () => Buffer.from(data.buffer, data.byteOffset, data.byteLength)};
    });
    return addAll(place, items);
  });

  // 資料を消す（v0.27.9）：パレットノートから消して画面に出さない。パソコンのファイルはそのまま残す。
  // 記録は「消した」印（status = 'removed'）にして残す。印があるので、LMS の同期・フォルダの読み直しで同じ資料をまた取り込まない
  // （同期は同じ URL・同じ中身を、フォルダの読み直しは同じ場所・同じ中身を、この記録で見つけて飛ばす）。
  // 授業の回のノート（アプリが作ったファイル）は、これまでどおり注釈などと一緒に片付ける
  handle('material.remove', async ({materialId}, e) => {
    const m = repo.get('material', id(materialId) ?? bad('資料が不正です')) ?? bad('資料がありません');
    if (m.source === 'note') return ctx.removeNote(m.id, e?.senderFrame); // ノートは注釈・元の写しなども片付ける（ipc/notes.js）
    repo.updateMaterial(m.id, {status: 'removed'});
    return {ok: true, was: m.status}; // was：「元に戻す」で戻す前の状態（material.restore）
  });

  // 消した資料を戻す（v0.42.4：消したあとの知らせの「元に戻す」）。消した印を、消す前の状態（ok・missing）に戻す
  handle('material.restore', async ({materialId, was}) => {
    const m = repo.get('material', id(materialId) ?? bad('資料が不正です')) ?? bad('資料がありません');
    if (m.status !== 'removed') bad('この資料は消していません');
    repo.updateMaterial(m.id, {status: was === 'missing' ? 'missing' : 'ok'});
    return {ok: true};
  });

  // 自分のフォルダ：作る（保存先の中に新しく）・パソコンのフォルダを登録する（選ぶ窓はメインで開く。パスは受け取らない）。
  // 登録は、選んだフォルダを 1 つ（each なし）か、中のフォルダを 1 つずつ（each。授業ごとのフォルダが入ったフォルダ）
  handle('folder.create', async ({name, scope, mode, each = false}) => {
    if (!['term', 'always'].includes(scope)) bad('フォルダの種類が不正です');
    if (mode === 'new') {
      const course = await folders.create({name: str(name, 200) ?? bad('フォルダの名前を入れてください'), scope, mode});
      return {courseId: course.id};
    }
    if (mode !== 'link') bad('フォルダの作り方が不正です');
    const win = getWindow();
    const opts = {
      title: each ? '授業ごとのフォルダが入っているフォルダ' : 'パレットノートに登録するフォルダ',
      properties: ['openDirectory']
    };
    // Mac App Store の版：登録したフォルダを次の起動でも読めるようにしおりを覚える（mas.js）
    const r = await openDialogKeep({dialog, win, opts, bookmarks: ctx.bookmarks});
    if (r.canceled || !r.filePaths.length) return {canceled: true};
    if (each === true) {
      const out = await folders.importCourses(r.filePaths[0], {scope});
      return {each: true, added: out.added.map((c) => c.name), failed: out.failed};
    }
    const course = await folders.create({name: str(name, 200) ?? '', scope, mode, dir: r.filePaths[0]});
    const scanned = await folders.scan(course.id);
    return {courseId: course.id, ...scanned};
  });

  handle('folder.scan', async ({courseId}) => folders.scan(id(courseId) ?? bad('このフォルダは見つかりませんでした')));

  // 自分のフォルダの中の下のフォルダ（付箋 1 枚）の名前を変える：パソコンのフォルダの名前を変えて、読み直す（中身の記録は SHA-256 で付いていく）
  handle('folder.renameSub', async ({courseId, sub, name}) => {
    const c = folders.folderCourse(id(courseId) ?? bad('このフォルダは見つかりませんでした'));
    return {
      ok: true,
      ...(await folders.renameSub(
        c.id,
        str(sub, 1000) ?? bad('このフォルダは見つかりませんでした'),
        str(name, 200) ?? ''
      ))
    };
  });

  // 自分のフォルダに付箋（下のフォルダ）を足す：パソコンのフォルダの中にフォルダを作る
  handle('folder.addSub', async ({courseId, name}) => {
    const c = folders.folderCourse(id(courseId) ?? bad('このフォルダは見つかりませんでした'));
    try {
      return {ok: true, ...(await folders.addSub(c.id, str(name, 200) ?? ''))};
    } catch (e) {
      bad(e.message);
    }
  });

  // 自分のフォルダの付箋（下のフォルダ）を消す：パソコンのフォルダを中のファイルごと OS のゴミ箱へ移し、読み直す
  handle('folder.removeSub', async ({courseId, sub}) => {
    const c = folders.folderCourse(id(courseId) ?? bad('このフォルダは見つかりませんでした'));
    // 最初の付箋（sub が空＝フォルダの直下）：直下のファイルをゴミ箱へ移し、付箋を隠す
    if (!(str(sub, 1000) ?? '')) return {ok: true, ...(await folders.removeRoot(c.id, (f) => files.trash(f)))};
    const p = folders.subPath(c, str(sub, 1000) ?? bad('付箋が不正です'));
    if (!(await fsp.stat(p).catch(() => null))?.isDirectory()) bad('フォルダが見つかりません');
    await files.trash(p);
    const added = repo.getSetting('folder.added', {}) ?? {};
    if (added[c.id])
      repo.setSetting('folder.added', {...added, [c.id]: added[c.id].filter((x) => x !== str(sub, 1000))});
    return {ok: true, ...(await folders.scan(c.id))};
  });

  // 授業フォルダ・自分のフォルダを消す（v0.27.9。それまでは「ホームから外す」＝非表示）：アプリの記録（回・資料・メモ・クイズ）を消し、
  // ホームにも設定にも出さない。パソコンのフォルダとファイルはそのまま残す（自分のフォルダは、登録し直せばまた使える）。
  // LMS の授業は「消した」と覚え（courses.deleted。LMS の学校と授業の ID）、次の同期で作り直さない（engine.reconcileCourses）
  const removeCourse = (courseId) => {
    const c = repo.get('course', id(courseId) ?? bad('この授業は見つかりませんでした')) ?? bad('授業がありません');
    if (c.kind === 'folder') {
      for (const key of ['folder.copies', 'folder.subs', 'folder.added', 'folder.rootHidden']) {
        const map = repo.getSetting(key, {}) ?? {};
        if (map[c.id]) {
          delete map[c.id];
          repo.setSetting(key, map);
        }
      }
    } else if (c.lms_id) {
      const conn = c.connection_id ? repo.get('connection', c.connection_id) : null;
      if (conn && conn.kind !== 'manual') {
        const list = repo.getSetting(DELETED_COURSES, []) ?? [];
        const key = deletedKey(conn, c.lms_id);
        if (!list.includes(key)) repo.setSetting(DELETED_COURSES, [...list, key]);
      }
    }
    repo.removeCourseDeep(c.id);
    return {ok: true};
  };
  handle('course.remove', ({courseId}) => removeCourse(courseId));
  // 前の名前（自分のフォルダを消す）。同じく、パソコンのフォルダは残す
  handle('folder.remove', ({courseId}) =>
    removeCourse(folders.folderCourse(id(courseId) ?? bad('このフォルダは見つかりませんでした')).id)
  );

  handle('folder.reveal', async ({courseId}) => {
    const c = folders.folderCourse(id(courseId) ?? bad('このフォルダは見つかりませんでした'));
    const e = await shell.openPath(c.dir);
    if (e) bad(`フォルダを開けませんでした（${e}）`);
    return {ok: true};
  });

  handle('folder.update', async ({courseId, name, scope}) => {
    let c = folders.folderCourse(id(courseId) ?? bad('このフォルダは見つかりませんでした'));
    const patch = {};
    if (name !== undefined) c = await folders.rename(c.id, str(name, 200) ?? ''); // パソコンのフォルダの名前も変える
    if (scope !== undefined) {
      if (!['term', 'always'].includes(scope)) bad('フォルダの種類が不正です');
      patch.scope = scope;
      // 今学期のフォルダにするときは、いまの学期に付け直す（前の学期のフォルダを今学期へ戻すとき）
      if (scope === 'term') patch.term_id = folders.termNow()?.id ?? c.term_id;
    }
    return {course: repo.updateCourse(c.id, patch)};
  });
}
