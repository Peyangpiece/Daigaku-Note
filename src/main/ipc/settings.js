// IPC の窓口：設定・ブラウザ・外部（settings.*・browser.install・shell.*）。index.js が register を呼ぶ（SPEC §12・DESIGN-M0 §4）
import {dialog, shell, app} from 'electron';
import {MINUTES_CHOICES} from '../../shared/attendance.js';
import {universityByCode, universityByName} from '../../shared/university-search.js';
import {CLASSIC_ID, isHex, lookByTemplate, templateIdOf} from '../../shared/skin.js';
import {checkDownloadDir} from '../../shared/paths.js';
import {openDialogKeep, realHome} from '../mas.js';
import {cleanUses, isRole} from '../../shared/profile.js';
import {LMS_TERMS_VERSION} from '../../shared/lms-terms.js';
import {ORDER_SCOPE, cleanColor, cleanKeys} from '../../shared/arrange.js';
import {id, httpsUrl, loginItem, FOLDER_LOOK_PARTS, bad} from './common.js';
import {domainOf, sharedHost, siteHost, tenantSharePoint} from '../import-source.js';

export function register({handle, ctx, repo}) {
  // 無料版と有料版（パソコンのアプリだけ。main/plan.js）。ctx.plan がない（iPad のアプリ）なら制限なし
  const noPlan = () => ({enforced: false, paid: true, code: null, expiresAt: null, expired: false, buyUrl: null});
  handle('plan.status', () => ctx.plan?.status() ?? noPlan());
  handle('plan.redeem', ({code}) => {
    if (!ctx.plan) return noPlan();
    const s = ctx.plan.redeem(String(code ?? '').slice(0, 400));
    ctx.cloud?.syncPlan().catch(() => {}); // 同期のアカウントにも渡す（置ける量が 5 GB になる）
    return s;
  });
  handle('plan.remove', () => ctx.plan?.remove() ?? noPlan());
  // サブスクリプション：買う（支払いの画面をブラウザで開く）・支払いが済んだか聞く・管理画面を開く
  handle('plan.buy', async () => {
    if (!ctx.plan) return noPlan();
    const {url} = ctx.plan.buy();
    await shell.openExternal(url);
    return ctx.plan.status();
  });
  handle('plan.refresh', async () => (ctx.plan ? ctx.plan.refresh() : noPlan()));
  handle('plan.portal', async () => {
    if (!ctx.plan) return noPlan();
    const {url} = await ctx.plan.portal();
    await shell.openExternal(url);
    return ctx.plan.status();
  });
  handle('settings.pickDownloadDir', async () => {
    const r = await openDialogKeep({
      dialog,
      opts: {
        title: '資料の保存先のフォルダ',
        defaultPath: ctx.rootDir(),
        properties: ['openDirectory', 'createDirectory']
      },
      bookmarks: ctx.bookmarks // Mac App Store の版：次の起動でも使えるようにしおりを覚える（mas.js）
    });
    if (r.canceled) return {dir: null};
    const dir = checkDownloadDir(r.filePaths[0], realHome(app));
    repo.setSetting('storage.root', dir);
    ctx.importer?.refresh().catch(() => {}); // 取り込みフォルダは保存先の中
    return {dir};
  });

  handle('settings.update', ({patch}) => {
    if (typeof patch.syncTime === 'string' && /^\d{2}:\d{2}$/.test(patch.syncTime))
      repo.setSetting('sync.time', patch.syncTime);
    if (typeof patch.classStart === 'boolean') repo.setSetting('sync.classStart', patch.classStart);
    if ([0, 1, 3, 6].includes(patch.everyHours)) repo.setSetting('sync.everyHours', patch.everyHours);
    if (['system', 'light', 'dark'].includes(patch.theme)) repo.setSetting('ui.theme', patch.theme);
    if (['normal', 'light', 'none'].includes(patch.rules)) repo.setSetting('ui.rules', patch.rules);
    if (typeof patch.experiments === 'boolean') repo.setSetting('experiments.makerPens', patch.experiments);
    if (typeof patch.notifications === 'boolean') repo.setSetting('ui.notifications', patch.notifications);
    if (typeof patch.studyTime === 'boolean') repo.setSetting('ui.studyTime', patch.studyTime); // 勉強時間を記録する（v0.44.2）
    if (MINUTES_CHOICES.includes(patch.classMinutes)) {
      repo.setSetting('timetable.minutes', patch.classMinutes);
      ctx.onAttendanceChanged?.();
    }
    // PDF の編集画面で次に貼る付箋の色（v0.16.20。着せ替えの「PDF の付箋」の代わり）
    if (typeof patch.fusenColor === 'string' && isHex(patch.fusenColor))
      repo.setSetting('pdf.fusenColor', patch.fusenColor.toLowerCase());
    if (typeof patch.calendarDismiss === 'string' && /^[\w-]{1,40}$/.test(patch.calendarDismiss))
      repo.setSetting('calendar.dismissed', [
        ...new Set([...repo.getSetting('calendar.dismissed', []), patch.calendarDismiss])
      ]);
    // 使う人・使い方・大学名（大学名はいまは記録するだけ）。人を変えたら、その人の使い方に合わないものは外す
    if (isRole(patch.role)) {
      repo.setSetting('profile.role', patch.role);
      repo.setSetting('profile.uses', cleanUses(patch.role, patch.uses ?? repo.getSetting('profile.uses', [])));
    } else if (patch.uses !== undefined)
      repo.setSetting('profile.uses', cleanUses(repo.getSetting('profile.role', null), patch.uses));
    if (patch.acceptLmsTerms === LMS_TERMS_VERSION)
      repo.setSetting('lms.terms', {version: LMS_TERMS_VERSION, at: new Date().toISOString()});
    // 大学：一覧から選んだときは学校コード（文部科学省）と名前を覚える（同じ大学の授業の候補・時間割の型を分ける鍵。v0.43.0）。
    // 名前だけ（一覧にない学校）のときは学校コードを外す
    if (typeof patch.universityCode === 'string' && patch.universityCode) {
      const u = universityByCode(patch.universityCode) ?? bad('大学を一覧から選んでください');
      repo.setSetting('profile.universityCode', u.code);
      repo.setSetting('profile.university', u.name);
    } else if (typeof patch.university === 'string') {
      const name = patch.university.trim().slice(0, 60);
      repo.setSetting('profile.university', name);
      repo.setSetting('profile.universityCode', universityByName(name)?.code ?? '');
    }
    // 大学のサイト（ホームページ・ポータルなどの URL）：組織のドメインだけを覚える（授業資料の自動取り込みで、大学のサイトか見分ける。v0.17.0）
    if (typeof patch.universityUrl === 'string') {
      const d = domainOf(patch.universityUrl);
      if (patch.universityUrl.trim() && !d)
        bad('大学のサイトの URL を読めませんでした（例：https://www.example-u.ac.jp/）');
      repo.setSetting('profile.universityDomain', d);
    }
    // 同じ大学の授業の候補（SPEC §8.9。既定はオン）
    if (typeof patch.catalogShare === 'boolean') repo.setSetting('catalog.share', patch.catalogShare);
    // 授業資料の自動取り込み（ダウンロードの見張り。import-watch.js）
    let importChanged = isRole(patch.role); // 社会人には取り込みを使わせないので、人を変えたら見張りを始め直す
    if (typeof patch.importEnabled === 'boolean') {
      repo.setSetting('import.enabled', patch.importEnabled);
      importChanged = true;
    }
    if (['ask', 'auto'].includes(patch.importMode)) repo.setSetting('import.mode', patch.importMode);
    if (typeof patch.importSiteAdd === 'string' || typeof patch.teamsSiteAdd === 'string') {
      const teams = typeof patch.teamsSiteAdd === 'string';
      const h = siteHost(teams ? patch.teamsSiteAdd : patch.importSiteAdd) || bad('サイトの URL を読めませんでした');
      // Teams の欄：大学ごとの SharePoint（〇〇.sharepoint.com）だけ。Teams のアドレス（teams.microsoft.com）は大学ごとでない
      if (teams && !tenantSharePoint(h))
        bad(
          'Teams の資料の置き場所（大学ごとの SharePoint）のアドレスを入れてください。Teams でファイルを「ブラウザーで開く」と、アドレス欄に https://〇〇.sharepoint.com/… と出ます'
        );
      // 共通のサービス（Google ドライブ・sharepoint.com など）は、だれの資料でも同じホストなので足せない（v0.17.2）
      if (sharedHost(h))
        bad(
          `${h} はだれでも使う共通のサービスなので、大学のサイトとしては足せません（大学と関係のないファイルまで取り込んでしまうため）。大学ごとのアドレス（〇〇.sharepoint.com など）を入れてください`
        );
      repo.setSetting('import.sites', [...new Set([...(repo.getSetting('import.sites', []) ?? []), h])].slice(0, 50));
    }
    if (typeof patch.importSiteRemove === 'string')
      repo.setSetting(
        'import.sites',
        (repo.getSetting('import.sites', []) ?? []).filter((h) => h !== patch.importSiteRemove)
      );
    if (importChanged) ctx.importer?.refresh().catch(() => {});
    // フォルダごとの色（タブ・フォルダ・マスキングテープ・新着の知らせ）。color が null ならその色を元に戻す。reset ですべて元に戻す
    if (patch.folderLook && typeof patch.folderLook === 'object') {
      const {courseId: fcid, part, color: c, reset} = patch.folderLook;
      const cid = id(fcid) ?? bad('このフォルダは見つかりませんでした');
      repo.get('course', cid) ?? bad('このフォルダは見つかりませんでした');
      const map = {...repo.getSetting('skin.folderLooks', {})};
      // 色は今のテンプレートで選んだものとして、テンプレートごとに覚える（ほかのテンプレートで選んだ色は残す）
      const tid = templateIdOf(repo.getSetting('skin.global', CLASSIC_ID));
      const by = {...lookByTemplate(map[cid], tid)};
      const look = {...(by[tid] ?? {})};
      if (reset === true) Object.keys(look).forEach((k) => delete look[k]);
      else {
        if (!FOLDER_LOOK_PARTS.includes(part)) bad('変える場所が不正です');
        if (c === null) delete look[part];
        else if (isHex(c)) look[part] = c.toLowerCase();
        else bad('色が不正です');
      }
      if (Object.keys(look).length) by[tid] = look;
      else delete by[tid];
      if (Object.keys(by).length) map[cid] = {byTemplate: by};
      else delete map[cid];
      repo.setSetting('skin.folderLooks', map);
    }
    // 並べ替え（右クリック →「並べ替え」で揺れる画面の ✓ を押したとき）：範囲ごとに鍵の並びを覚える。keys が空なら元の並びに戻す
    if (patch.order && typeof patch.order === 'object') {
      const {scope, keys} = patch.order;
      if (typeof scope !== 'string' || !ORDER_SCOPE.test(scope)) bad('並べる場所が不正です');
      const list = cleanKeys(keys) ?? bad('並びが不正です');
      const map = {...repo.getSetting('ui.order', {})};
      if (list.length) map[scope] = list;
      else delete map[scope];
      repo.setSetting('ui.order', map);
    }
    // 付箋の色（右クリック →「色を変える」）：1〜5 の --pop。null ならもとの色に戻す
    if (patch.stickyColor && typeof patch.stickyColor === 'object') {
      const {courseId: scid, key, color} = patch.stickyColor;
      const cid = id(scid) ?? bad('この授業は見つかりませんでした');
      repo.get('course', cid) ?? bad('この授業は見つかりませんでした');
      if (typeof key !== 'string' || key.length > 400) bad('付箋が不正です');
      const c = cleanColor(color);
      if (c === undefined) bad('色が不正です');
      const map = {...repo.getSetting('ui.stickyColors', {})};
      const one = {...(map[cid] ?? {})};
      if (c === null) delete one[key];
      else one[key] = c;
      if (Object.keys(one).length) map[cid] = one;
      else delete map[cid];
      repo.setSetting('ui.stickyColors', map);
    }
    if (patch.resetRoot === true) {
      repo.setSetting('storage.root', null);
      ctx.importer?.refresh().catch(() => {}); // 取り込みフォルダは保存先の中
    }
    if (patch.skipSetup === true) repo.setSetting('setup.skipped', true); // 初回のセットアップを終えた（次から起動時に出さない。LMS は任意で、設定からつなぐ）
    if (typeof patch.openAtLogin === 'boolean') {
      if (!loginItem().available) bad('ログイン時の起動は、アプリとして入れたパレットノートでだけ設定できます');
      app.setLoginItemSettings({openAtLogin: patch.openAtLogin});
    }
    return {ok: true};
  });

  handle('browser.install', async () => {
    if (ctx.browser?.state === 'pending') return {ok: true, message: '準備中です'};
    ctx.browser = {state: 'pending', message: ''};
    await ctx.installBrowser?.();
    return {ok: ctx.browser.state === 'ready', message: ctx.browser.message};
  });

  handle('shell.openExternal', ({url}) => {
    const u = httpsUrl(url) ?? bad('URL が不正です');
    shell.openExternal(u);
    return {ok: true};
  });

  handle('shell.openRoot', () => shell.openPath(ctx.rootDir()).then((e) => (e ? {error: e} : {ok: true})));
}
