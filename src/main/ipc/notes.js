// IPC の窓口：授業の回のノート（note.*）と、PDF・ノートに貼る写真（photo.*）。index.js が register を呼ぶ（SPEC §8.6・§9.3）
import {app} from 'electron';
import {promises as fsp} from 'node:fs';
import path from 'node:path';
import {sha256} from '../sync/files.js';
import {annoKey, readBase, replaceFile, originalPath} from '../pdf-save.js';
import {appendNotePage, cleanPaper, createNotePdf, rebuildNotePdf, removeLastNotePage} from '../note-pdf.js';
import {SCAN_FORMAT_IDS} from '../../shared/scan-code.js';
import {sanitizeFileName, uniqueName} from '../../shared/naming.js';
import {analogDesign} from '../../shared/notebooks.js';
import {isPng} from '../pdf-export.js';
import {createSerial} from '../serial.js';
import {id, bad, str} from './common.js';
import {sendMain} from '../frames.js';
import * as trial from '../trial-note.js';

/** ノートのファイル名（回ごと。同じ回フォルダの中でも、自分のフォルダの中でも名前が重ならないように回を入れる） */
/** 本人が付けたノートの名前（前後の空白と「.pdf」を外し、80 字まで。空なら ''） */
export function noteLabel(name) {
  return String(name ?? '')
    .trim()
    .replace(/\.pdf$/i, '')
    .trim()
    .slice(0, 80);
}

export function noteName(round) {
  if (!round || round.user_made) return 'ノート.pdf'; // 自分で足した付箋は回の番号を出さない（付箋ごとに別のフォルダ）
  return round.number > 0 ? `ノート 第${round.number}回.pdf` : 'ノート その他.pdf';
}

// 写真：JPEG・PNG（レンダラが長い辺 2400 px までに縮めたもの）。userData/photos/<SHA-256>.<拡張子> に置く
const PHOTO_MAX = 12 * 1024 * 1024;
const photoExt = (b) =>
  b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
    ? 'jpg'
    : b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
      ? 'png'
      : null;

export function register({handle, ctx, repo, files, folders, getWindow, notifyOthers = () => {}}) {
  const originalsDir = () => path.join(app.getPath('userData'), 'originals');
  const photosDir = () => path.join(app.getPath('userData'), 'photos');
  // ノートの上の欄に印刷する画像（授業・回・題・日付。ノートごと）。足すページにも同じものを印刷する
  const headerFile = (mid) => path.join(app.getPath('userData'), 'notes', `${mid}-head.png`);
  const readHeader = (mid) => fsp.readFile(headerFile(mid)).catch(() => null);
  const changed = () => sendMain(getWindow()?.webContents, 'state.changed', {});
  const okHeader = (header) =>
    header instanceof Uint8Array && header.length <= 512 * 1024 && isPng(header) ? Buffer.from(header) : null;
  const saveHeader = async (mid, head, text) => {
    if (head) {
      await fsp.mkdir(path.dirname(headerFile(mid)), {recursive: true});
      await replaceFile(headerFile(mid), head);
    }
    repo.setSetting(`note.head.${mid}`, text ?? '');
  };

  // 同じノートのページの足し引き・描き直しは 1 つずつ（パソコンとスマホでほぼ同時に足すと、同じ元の写しから作った後のほうが
  // 先のほうを上書きし、注釈の付け替え先が食い違って書いたものが見えなくなるため）
  const exclusive = ctx.noteSerial ?? createSerial();

  /** 回のノート（なければ null） */
  const noteOf = (courseId, roundId) =>
    repo
      .listMaterials(courseId)
      .find((m) => m.source === 'note' && (m.round_id ?? null) === (roundId ?? null) && m.status === 'ok') ?? null;

  // 回のノートを開く。なければ作る（A4 縦・1 ページ。紙は paper：横罫・方眼、行の間 6・7 mm。header は上の欄に印刷する PNG）。
  // 戻り：{materialId, created}
  // fresh：あっても新しく作る（1 つの付箋に何冊でも。v0.32.0）。name：ノートの名前（ファイルの名前・題。空なら「ノート」など）
  handle('note.open', async (args) => {
    const {courseId, roundId, sub = '', paper, header, headerText = '', fresh = false, name = ''} = args ?? {};
    let course = repo.get('course', id(courseId) ?? bad('この授業は見つかりませんでした')) ?? bad('授業がありません');
    const term = repo.get('term', course.term_id) ?? bad('学期がありません');
    let round = null;
    // 自分のフォルダの付箋（下のフォルダ sub）のノートは、その下のフォルダに置く（付箋ごとに 1 冊）
    const subDir =
      course.kind === 'folder' ? (str(sub, 1000) ? folders.subPath(course, str(sub, 1000)) : course.dir) : null;
    if (course.kind === 'folder') round = folders.roundOf(course);
    else {
      round = repo.get('round', id(roundId) ?? bad('回が不正です')) ?? bad('回がありません');
      if (round.course_id !== course.id) bad('別の授業の回です');
    }
    // 同じ回のノートを 2 冊作らない（続けて押したとき）
    const folderCourse = course;
    if (subDir) course = {...course, dir: subDir};
    return exclusive(`open:${course.id}:${round?.id ?? ''}:${subDir ?? ''}`, async () => {
      const have =
        fresh === true
          ? null
          : subDir
            ? (repo
                .listMaterials(course.id)
                .find((m) => m.source === 'note' && m.status === 'ok' && path.dirname(m.path) === subDir) ?? null)
            : noteOf(course.id, round?.id);
      if (have) return {materialId: have.id, created: false};
      const d = cleanPaper(paper);
      const head = okHeader(header);
      // 自分のフォルダは回を分けないので「ノート.pdf」・題も回なし（「その他」は授業の回の呼び方）
      const folder = course.kind === 'folder';
      const label =
        folder || !round
          ? ''
          : round.user_made
            ? round.title_user
              ? ` ${round.title_user}`
              : ''
            : round.number > 0
              ? ` 第${round.number}回`
              : ' その他';
      const subName = subDir && subDir !== folderCourse.dir ? ` ${path.basename(subDir)}` : '';
      const own = noteLabel(name);
      const bytes = await createNotePdf(d, {
        title: `${course.name}${label}${subName} ${own || 'ノート'}`,
        header: head
      });
      const r = await files.addOwn({
        term,
        course,
        round,
        name: own ? `${own}.pdf` : folder ? 'ノート.pdf' : noteName(round),
        data: bytes,
        source: 'note'
      });
      repo.updateMaterial(r.material.id, {pages: 1});
      repo.setSetting(`note.design.${r.material.id}`, d);
      await saveHeader(r.material.id, head, head ? String(headerText).slice(0, 300) : '');
      changed();
      return {materialId: r.material.id, created: true};
    });
  });

  // アナログノートから取り込んだページ（ページの番号 → 紙の形式）。描き直すときもそのページはスキャン用の紙のまま
  const scanKey = (mid) => `note.scanPages.${mid}`;
  const scanPages = (mid) => repo.getSetting(scanKey(mid), {}) ?? {};
  const pageDesigns = (mid) =>
    Object.fromEntries(Object.entries(scanPages(mid)).map(([page, f]) => [page, analogDesign(f)]));

  /** ノートの元の写しを入れ替える：新しい写しを置き、注釈・しおりを付け替える（ファイルへの描き込みは次の上書き保存で） */
  const rebase = async (m, bytes, pages) => {
    const h = sha256(Buffer.from(bytes));
    await fsp.mkdir(originalsDir(), {recursive: true});
    await replaceFile(originalPath(originalsDir(), h), Buffer.from(bytes));
    const old = annoKey(m);
    repo.rekeyAnnotations(old, h);
    repo.updateMaterial(m.id, {base_sha256: h, pages});
    // 前の元の写しは、ほかに使う資料がなければ消す（ページを足し引きするたびに残っていかないように）
    if (old !== h && !repo.shaInUse(old))
      await fsp.rm(originalPath(originalsDir(), old), {force: true}).catch(() => {});
  };
  /** ノートと今の元の写し。足し引きの順番待ち（exclusive）の中で読むので、いつも前の足し引きのあとの写し */
  const noteMaterial = async (materialId) => {
    const m = repo.get('material', id(materialId) ?? bad('ノートが不正です')) ?? bad('ノートがありません');
    if (m.source !== 'note' || !/\.pdf$/i.test(m.path)) bad('ページを足し引きできるのはノートだけです');
    if (m.status !== 'ok') bad('ノートのファイルが見つかりません');
    const base = await readBase(m, originalsDir()).catch(() => bad('ノートを読めませんでした'));
    if (!base.pristine) bad('元のノートの写しが見つからないため、ページを足し引きできません');
    return {m, base: base.bytes};
  };
  const asBytes = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

  // ノートの最後にページを 1 枚足す（同じ紙・同じ上の欄）。戻り：{pages, bytes}（新しい元の写し。画面は開き直さずに最後のページだけ足す）。
  // 同じノートを開いているほかの窓にも知らせる（note.pages）
  handle('note.addPage', ({materialId}, e) =>
    trial.isTrial(materialId)
      ? trial.addTrialPage()
      : exclusive(String(materialId), async () => {
          const {m, base} = await noteMaterial(materialId);
          const design = repo.getSetting(`note.design.${m.id}`, null) ?? {};
          const {bytes, pages} = await appendNotePage(base, design, {header: await readHeader(m.id)});
          await rebase(m, bytes, pages);
          changed();
          const out = {pages, bytes: asBytes(bytes)};
          if (e?.senderFrame) notifyOthers(e.senderFrame, 'note.pages', {materialId: m.id, ...out});
          return out;
        })
  );

  // アナログノートをスマホで撮る（scan-relay.js）：取り込みの窓が開いたら、スマホから受け始める。
  // スマホに見せる送り先（授業・回）をここで作る。戻り：{id, mobile: {enabled, devices}}（スマホ連携がオンか・つないだスマホの数）
  handle('scan.remoteOpen', async ({courseId, roundId, materialId}, e) => {
    let c = null;
    let r = null;
    if (materialId != null) {
      const m = repo.get('material', id(materialId) ?? bad('ノートが不正です'));
      c = m?.course_id ? repo.get('course', m.course_id) : null;
      r = m?.round_id ? repo.get('round', m.round_id) : null;
    } else {
      c = courseId != null ? repo.get('course', id(courseId) ?? bad('授業が不正です')) : null;
      r = roundId != null ? repo.get('round', id(roundId) ?? bad('回が不正です')) : null;
    }
    // 回の呼び方はノートの上の欄と同じ（renderer/notebook.js）：番号のない回（0）は付けた題か「その他」
    const roundName = r ? (r.number > 0 ? `第${r.number}回` : r.title_user || 'その他') : null;
    const label = [c?.name, roundName].filter(Boolean).join(' ') || 'ノート';
    const sid = ctx.scanRelay.open(e?.senderFrame ?? e?.sender, label);
    const mob = ctx.mobile;
    const devices = mob ? (await mob.devices.list()).length : 0;
    return {id: sid, mobile: {enabled: !!mob?.server.running, devices}};
  });
  // 窓が 2 秒ごとに見る：スマホが撮る画面を開いているか・スマホ連携がオンか・つないだスマホの数
  handle('scan.remoteState', async ({id: sid}) => {
    const mob = ctx.mobile;
    return {
      phoneSeen: ctx.scanRelay.phoneSeen(String(sid ?? '')),
      enabled: !!mob?.server.running,
      devices: mob ? (await mob.devices.list()).length : 0
    };
  });
  handle('scan.remoteClose', ({id: sid}) => (ctx.scanRelay.close(String(sid ?? '')), {ok: true}));
  // 窓が、スマホから来た 1 枚を読み終えた（読めたか・知らせる言葉）
  handle('scan.remoteReply', ({photoId, result}) => ({ok: ctx.scanRelay.reply(String(photoId ?? ''), result)}));

  // アナログノートの取り込み（docs/SPEC-SCAN.md）：取り込んだ紙の形式ごとに、スキャン用の紙（B5）のページを足す。
  // fresh（ノートを今作って、1 ページ目がまだ白紙）なら 1 ページ目を最初の紙にする（1 ページ目の紙はノートを作るときに選んだもの）。
  // 上の欄の字（授業・回）は刷らない（紙に書いた日付・題がそのまま写るため）。戻り：{pages, first}（最初の取り込みのページ）
  handle('note.addScanPages', ({materialId, formats, fresh = false}, e) =>
    exclusive(String(materialId), async () => {
      const list = Array.isArray(formats) ? formats.slice(0, 200) : bad('紙の形式が不正です');
      if (!list.length || list.some((f) => !SCAN_FORMAT_IDS.includes(f))) bad('紙の形式が不正です');
      const {m, base} = await noteMaterial(materialId);
      let bytes = base;
      let pages = m.pages ?? 1;
      const add = fresh ? list.slice(1) : list;
      for (const f of add) {
        const r = await appendNotePage(bytes, analogDesign(f));
        bytes = r.bytes;
        pages = r.pages;
      }
      if (add.length) await rebase(m, bytes, pages);
      const first = pages - list.length + 1;
      repo.setSetting(scanKey(m.id), {
        ...scanPages(m.id),
        ...Object.fromEntries(list.map((f, i) => [first + i, f]))
      });
      changed();
      const out = {pages, first, bytes: asBytes(bytes)};
      if (e?.senderFrame && add.length)
        notifyOthers(e.senderFrame, 'note.pages', {materialId: m.id, pages, bytes: asBytes(bytes), replace: true});
      return out;
    })
  );

  // ノートの最後のページを消す（何も書いていない・付箋もない白紙のときだけ。1 ページは残す）。戻り：{pages}
  handle('note.removePage', ({materialId}, e) =>
    trial.isTrial(materialId)
      ? trial.removeTrialPage()
      : exclusive(String(materialId), async () => {
          const {m, base} = await noteMaterial(materialId);
          const r = await removeLastNotePage(base).catch((err) => bad(err.message));
          const last = r.pages + 1; // 消すページの番号
          const key = annoKey(m);
          if (
            repo.listAnnotations(key).some((a) => a.page === last) ||
            repo.listBookmarks(key).some((b) => b.page === last)
          )
            bad('最後のページに書いたもの・付箋があるため消せません');
          await rebase(m, r.bytes, r.pages);
          const sp = scanPages(m.id);
          if (sp[last]) {
            delete sp[last];
            repo.setSetting(scanKey(m.id), sp);
          }
          changed();
          if (e?.senderFrame) notifyOthers(e.senderFrame, 'note.pages', {materialId: m.id, pages: r.pages});
          return {pages: r.pages};
        })
  );

  // ノートの紙を変える（横罫・方眼、行の間 6・7 mm）。同じページ数・同じ上の欄のまま描き直す（書いたものは注釈なのでそのまま）。
  // 戻り：{pages, bytes, paper}。同じノートを開いているほかの画面にも知らせる（note.pages の replace）
  handle('note.setPaper', ({materialId, paper}, e) =>
    trial.isTrial(materialId)
      ? trial.setTrialPaper(paper)
      : exclusive(String(materialId), async () => {
          const {m, base} = await noteMaterial(materialId);
          const d = cleanPaper(paper);
          const {bytes, pages} = await rebuildNotePdf(base, d, {
            header: await readHeader(m.id),
            pageDesigns: pageDesigns(m.id)
          });
          repo.setSetting(`note.design.${m.id}`, d);
          await rebase(m, bytes, pages);
          const out = {pages, bytes: asBytes(bytes), paper: d};
          if (e?.senderFrame) notifyOthers(e.senderFrame, 'note.pages', {materialId: m.id, ...out, replace: true});
          return out;
        })
  );

  // 上の欄の字（授業・回・題・日付）が変わっていたら、ノートを同じページ数のまま描き直す（回の題や日付が同期で変わったときなど。
  // 書いたものは注釈なので消えない）。ノートを開くたびにレンダラが今の字で呼ぶ。戻り：{changed: false} か {changed: true, pages, bytes}
  handle('note.setHeader', ({materialId, text, header}) =>
    trial.isTrial(materialId)
      ? {changed: false}
      : exclusive(String(materialId), async () => {
          const clean = String(text ?? '').slice(0, 300);
          const head = okHeader(header);
          const m0 = repo.get('material', id(materialId) ?? bad('ノートが不正です')) ?? bad('ノートがありません');
          if (!clean || !head || m0.source !== 'note' || repo.getSetting(`note.head.${m0.id}`, null) === clean)
            return {changed: false};
          const {m, base} = await noteMaterial(materialId);
          const design = repo.getSetting(`note.design.${m.id}`, null) ?? {};
          // アナログノートから作ったノートには上の欄の字を刷らない（紙に書いた日付・題がそのまま写る）
          if (design.analog) return {changed: false};
          const {bytes, pages} = await rebuildNotePdf(base, design, {header: head, pageDesigns: pageDesigns(m.id)});
          await saveHeader(m.id, head, clean);
          await rebase(m, bytes, pages);
          return {changed: true, pages, bytes: asBytes(bytes)};
        })
  );

  // ノートの名前を変える（v0.32.1）：同じフォルダの中でファイルの名前を変え、記録（名前・場所）も直す。
  // 同じ名前のファイルがあれば「(2)」を付ける。大きさと更新日時は変わらないので、自分のフォルダの読み直しでも同じノートのまま。
  // 上書き保存と重ならないよう、そのノートの書き込みと 1 つずつ順に行う
  handle('note.rename', async ({materialId, name}) => {
    const mid = id(materialId) ?? bad('ノートが不正です');
    return exclusive(String(mid), async () => {
      const m = repo.get('material', mid) ?? bad('ノートがありません');
      if (m.source !== 'note') bad('ノートではありません');
      const label = noteLabel(name);
      if (!label) bad('名前を入れてください');
      const want = sanitizeFileName(`${label}.pdf`);
      if (want === m.name) return {ok: true, name: m.name};
      if (!(await fsp.stat(m.path).catch(() => null))?.isFile()) bad('ノートのファイルが見つかりません');
      const dir = path.dirname(m.path);
      const fold = (x) => x.normalize('NFC').toLowerCase();
      const taken = new Set(
        (await fsp.readdir(dir).catch(() => [])).filter((x) => x !== path.basename(m.path)).map(fold)
      );
      const file = path.join(
        dir,
        uniqueName(want, (c) => taken.has(fold(c)))
      );
      if (file !== m.path) await fsp.rename(m.path, file);
      repo.updateMaterial(m.id, {name: path.basename(file), path: file});
      changed();
      return {ok: true, name: path.basename(file)};
    });
  });

  // ノートを消す：ファイルはパソコンのゴミ箱へ（描き込んで保存した中身はそのまま。ゴミ箱から戻せる）。記録・注釈・付箋・元の写し・
  // 上の欄の画像・紙の設定も片付ける。開いているほかの窓（横に並べた窓など）には note.removed を知らせ、閉じさせる
  const removeNote = (mid, from = null) =>
    exclusive(String(mid), async () => {
      const m = repo.get('material', mid) ?? bad('ノートがありません');
      if (m.source !== 'note') bad('ノートではありません');
      const key = annoKey(m);
      // ファイルがもうなければ（Finder で消した・ほかのパソコンへ移したなど）、記録だけ片付ける
      if (m.status === 'ok' && (await fsp.stat(m.path).catch(() => null))) await files.trash(m.path);
      repo.remove('material', m.id);
      if (!repo.shaInUse(key)) {
        // 貼った写真：ほかの PDF・ノートで使っていなければ写しも消す
        const photos = new Set();
        for (const a of repo.listAnnotations(key)) {
          let st = null;
          try {
            st = JSON.parse(a.style_json ?? 'null');
          } catch {
            st = null;
          }
          if (a.kind === 'stamp' && st?.type === 'photo' && /^[0-9a-f]{64}$/.test(st.ref ?? '')) photos.add(st.ref);
        }
        repo.removeAnnotationsFor(key);
        for (const ref of photos)
          if (!repo.photoInUse(ref))
            for (const ext of ['jpg', 'png'])
              await fsp.rm(path.join(photosDir(), `${ref}.${ext}`), {force: true}).catch(() => {});
        await fsp.rm(originalPath(originalsDir(), key), {force: true}).catch(() => {});
      }
      await fsp.rm(headerFile(m.id), {force: true}).catch(() => {});
      repo.removeSetting(`note.design.${m.id}`);
      repo.removeSetting(scanKey(m.id));
      repo.removeSetting(`note.head.${m.id}`);
      notifyOthers(from, 'note.removed', {materialId: m.id});
      changed();
      return {ok: true};
    });
  ctx.removeNote = removeNote;

  // 写真を取っておく。戻り：{id}（SHA-256。貼りもの style.ref に入れる）
  handle('photo.add', async ({bytes}) => {
    if (!(bytes instanceof Uint8Array) || !bytes.length) bad('写真が不正です');
    if (bytes.length > PHOTO_MAX) bad('写真が大きすぎます（12 MB まで）');
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ext = photoExt(buf) ?? bad('貼れるのは JPEG・PNG の写真です');
    const h = sha256(buf);
    await fsp.mkdir(photosDir(), {recursive: true});
    const file = path.join(photosDir(), `${h}.${ext}`);
    if (!(await fsp.stat(file).catch(() => null))) await replaceFile(file, buf);
    return {id: h};
  });

  // 写真の中身（data: URL）。戻り：{urls: {id: url}}（見つからないものは入れない）
  handle('photo.data', async ({ids}) => {
    const urls = {};
    for (const pid of Array.isArray(ids) ? ids.slice(0, 200) : []) {
      if (!/^[0-9a-f]{64}$/.test(pid ?? '')) continue;
      for (const [ext, mime] of [
        ['jpg', 'image/jpeg'],
        ['png', 'image/png']
      ]) {
        const b = await fsp.readFile(path.join(photosDir(), `${pid}.${ext}`)).catch(() => null);
        if (b) {
          urls[pid] = `data:${mime};base64,${b.toString('base64')}`;
          break;
        }
      }
    }
    return {urls};
  });
}
