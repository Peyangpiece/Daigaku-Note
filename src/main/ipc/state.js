// IPC の窓口：状態の読み込みとポイント（state.get・points.*）。index.js が register を呼ぶ（SPEC §12・DESIGN-M0 §4）
import {app} from 'electron';
import {DEFAULT_MINUTES} from '../../shared/attendance.js';
import path from 'node:path';
import {CLASSIC_ID, lookByTemplate, templateIdOf} from '../../shared/skin.js';
import {defaultRoot} from '../../shared/paths.js';
import {MAS, storageBase} from '../mas.js';
import {currentTerm} from '../../shared/term.js';
import {PERIOD_PRESETS, todayJst} from '../../shared/schedule.js';
import {STUDY_DAYS} from '../../shared/study.js';
import {addDays} from '../../shared/holidays.js';
import {annoKey} from '../pdf-save.js';
import {stationeryState} from '../../shared/stationery.js';
import {claimLogin, pointsState, redeemCode} from '../../shared/points.js';
import {findCode} from '../../shared/secret-codes.js';
import {bad, loginItem, reviewSummary} from './common.js';
import {autoLoginStopped} from '../login-strikes.js';

/**
 * フォルダごとの色（{授業の id: {byTemplate: {テンプレートの id: 色}}}）。前の版の形は今の形に直して保存する。
 * どのテンプレートで選んだかの印がない色（v0.12.7 まで）は、今のテンプレートで選んだものとみなす
 */
function folderLooks(repo) {
  const looks = repo.getSetting('skin.folderLooks', {}) ?? {};
  const tid = templateIdOf(repo.getSetting('skin.global', CLASSIC_ID));
  let changed = false;
  for (const [cid, look] of Object.entries(looks)) {
    if (look?.byTemplate) continue;
    const by = lookByTemplate(look, tid);
    if (Object.keys(by).length) looks[cid] = {byTemplate: by};
    else delete looks[cid];
    changed = true;
  }
  if (changed) repo.setSetting('skin.folderLooks', looks);
  return looks;
}

/** 前回の同期と、その失敗（ホームの「失敗 n 件」を押すと出す） */
function lastSync(repo) {
  const run = repo.lastSyncRun();
  return run ? {...run, errors: run.failures ? repo.syncErrors(run.id) : []} : null;
}

export function register({handle, ctx, repo}) {
  // ログインボーナス：その日に初めて開いたときに 1 回だけ（shared/points.js）。画面が起動のあとに 1 回呼ぶ（state.get は読むだけ）
  handle('points.claimLogin', () => {
    const login = claimLogin(repo.getSetting('points', null));
    if (login.gained) repo.setSetting('points', login.points);
    return {gained: login.gained, points: pointsState(login.points)};
  });

  // シークレットコード（shared/secret-codes.js）：管理者が配ったコードを入れるとポイントがもらえる。続けて間違えたら少し待たせる
  let tries = [];
  handle('points.redeem', ({code} = {}) => {
    const t = Date.now();
    tries = tries.filter((x) => t - x < 10 * 60 * 1000);
    if (tries.length >= 10) bad('間違いが続いたので、10 分ほどしてからもう一度入れてください');
    const entry = findCode(typeof code === 'string' ? code.slice(0, 60) : '');
    if (!entry) {
      tries.push(t);
      bad('コードが違います');
    }
    const r = redeemCode(repo.getSetting('points', null), entry);
    repo.setSetting('points', r.points);
    return {gained: r.gained, label: entry.label, points: pointsState(r.points)};
  });

  handle('state.get', async () => {
    const terms = repo.listTerms();
    // 自動ログインはオンなのに、保存した ID・パスワードがない・読めなかった（設定とホームで入れ直しを促す）。復号はここではしない
    const secretKeys = new Set(ctx.secrets?.keys?.() ?? []);
    const passwordUnreadable = (c) =>
      !!c.save_password &&
      (!secretKeys.has(`conn:${c.id}:password`) || !!ctx.secrets?.isLocked?.(`conn:${c.id}:password`));
    const connections = repo.listConnections().map(({session_json: _session, ...c}) => ({
      ...c,
      password_unreadable: passwordUnreadable(c),
      // 自動ログインを止めた理由と時刻（パスワードが続けて 2 回通らなかった。設定に出す）
      auto_login_stopped: c.save_password ? null : autoLoginStopped(repo, c.id)
    })); // ログインの記録は渡さない
    // 授業ごとに引かず、全授業ぶんをまとめて引いて配る（授業が増えても問い合わせの数が増えない）
    const unread = repo.countUnreadAll();
    const courses = repo.listCourses().map((c) => ({...c, unread: unread[c.id] ?? 0}));
    const roundsAll = repo.listRoundsAll();
    // 消した資料（status = 'removed'。記録は同期で取り直さないために残す）は画面に出さない
    const materialsAll = Object.fromEntries(
      Object.entries(repo.listMaterialsAll()).map(([cid, list]) => [cid, list.filter((m) => m.status !== 'removed')])
    );
    const quizzesAll = repo.listQuizzesAll();
    const rounds = Object.fromEntries(courses.map((c) => [c.id, roundsAll[c.id] ?? []]));
    // 自分のフォルダの資料は、フォルダの中のどの下のフォルダにあるか（sub）も渡す。パスそのものは渡さない
    const sub = (c, m) =>
      c.kind === 'folder' && c.dir ? path.relative(c.dir, path.dirname(m.path)).split(path.sep).join('/') : '';
    // しおりと文字隠しマーカーは注釈の鍵（上書き保存した PDF は元の中身の base_sha256）で数える
    const marks = repo.bookmarkCounts();
    const maskCounts = repo.maskCounts();
    // 自分のフォルダの中の同じ中身の写し（folders.js の scan が覚える）：元の資料と同じ id で、写しの場所にも出す（開くと元の資料）
    const copies = repo.getSetting('folder.copies', {}) ?? {};
    const folderSubs = repo.getSetting('folder.subs', {}) ?? {};
    const folderAdded = repo.getSetting('folder.added', {}) ?? {}; // 付箋（下のフォルダ）を足した順
    const rootHidden = repo.getSetting('folder.rootHidden', {}) ?? {}; // 最初の付箋を消した印
    const copiesOf = (c, list) =>
      c.kind === 'folder'
        ? (copies[c.id] ?? []).flatMap((x) => {
            const o = list.find((m) => m.id === x.of && m.status === 'ok');
            return o ? [{...o, path: x.path, name: path.basename(x.path), copyOf: o.name}] : [];
          })
        : [];
    const materials = Object.fromEntries(
      courses.map((c) => [
        c.id,
        [...(materialsAll[c.id] ?? []), ...copiesOf(c, materialsAll[c.id] ?? [])].map(({path: p, ...m}) => ({
          ...m,
          sub: sub(c, {path: p}),
          bookmarks: marks[annoKey(m)] ?? 0,
          masks: maskCounts[annoKey(m)] ?? 0
        }))
      ])
    );
    const today = todayJst();
    return {
      today, // 日本時間の今日（画面もこれを使う）
      connections,
      terms,
      currentTermId: currentTerm(terms, today)?.id ?? terms.at(-1)?.id ?? null,
      // 自分のフォルダは、下のフォルダの一覧（subs：相対パス。空のフォルダも付箋で出す）も渡す
      courses: courses.map(({dir, ...c}) =>
        c.kind === 'folder'
          ? {
              ...c,
              dirName: path.basename(dir ?? ''),
              subs: folderSubs[c.id] ?? [],
              added: folderAdded[c.id] ?? [],
              rootHidden: !!rootHidden[c.id]
            }
          : c
      ),
      rounds,
      materials,
      tasks: repo.listTasks(), // 課題と締め切り（shared/tasks.js。ホーム・授業の画面に出す）
      attendance: repo.listAttendance(), // 出席（shared/attendance.js。時間割・ホーム・授業の画面）
      study: repo.listStudy(addDays(today, -STUDY_DAYS)), // 勉強時間（shared/study.js。ホームの付箋・フォルダの画面）
      imports: ctx.importer?.list() ?? [], // 授業資料の自動取り込みの振り分け待ち（import-watch.js）
      plan: ctx.plan?.status() ?? null, // 無料版・有料版（パソコンのアプリだけ。iPad のアプリは null＝制限なし。main/plan.js）
      lite: !!ctx.lite, // ライト（App Store の版の有料プラン）を申し込める版か（shared/lite.js）
      settings: {
        root: ctx.rootDir(),
        defaultRoot: defaultRoot(storageBase(app)),
        appStore: MAS, // Mac App Store の版（mas.js）：App Sandbox で使えないもの（大学のサービスとの連携など）を出さない
        syncTime: repo.getSetting('sync.time', '16:30'),
        classStart: repo.getSetting('sync.classStart', true),
        everyHours: repo.getSetting('sync.everyHours', 0),
        theme: repo.getSetting('ui.theme', 'system'),
        rules: repo.getSetting('ui.rules', 'normal'),
        folderLooks: folderLooks(repo), // フォルダごとの色 {授業の id: {byTemplate: {テンプレートの id: {card, tab, tape, badge}}}}（右クリック →「着せ替え…」）
        role: repo.getSetting('profile.role', null), // 使う人（profile.js の ROLES）。まだ選んでいなければ null
        uses: repo.getSetting('profile.uses', []), // 使い方（profile.js の USES の鍵）
        university: repo.getSetting('profile.university', ''),
        universityCode: repo.getSetting('profile.universityCode', ''), // 一覧から選んだ大学の学校コード（文部科学省。v0.43.0）
        universityDomain: repo.getSetting('profile.universityDomain', ''), // 大学のサイトの組織のドメイン（例 aichi-edu.ac.jp）
        catalogShare: repo.getSetting('catalog.share', true) !== false, // 同じ大学の授業の候補（SPEC §8.9）
        // 授業資料の自動取り込み（import-watch.js）：オンか・聞くか自動か・足したサイト・振り分け待ちの数
        import: {
          enabled: repo.getSetting('import.enabled', false) === true,
          mode: repo.getSetting('import.mode', 'ask'),
          sites: repo.getSetting('import.sites', []) ?? [],
          pending: (repo.getSetting('import.pending', []) ?? []).length
        },
        lmsTerms: repo.getSetting('lms.terms', null), // 大学サービスとの連携の利用規約に同意した版と日時
        aiConsent: repo.getSetting('quiz.consent', null), // AI に送るものへの同意（版と日時。shared/policy.js）
        experiments: repo.getSetting('experiments.makerPens', false), // 前の版の設定（いまは使わない。設定の形を変えないために残す）
        order: repo.getSetting('ui.order', {}) ?? {}, // 並べ替えた並び {範囲: [鍵]}（shared/arrange.js）
        stickyColors: repo.getSetting('ui.stickyColors', {}) ?? {}, // 付箋の色 {授業の id: {鍵: 1〜5}}
        fusenColor: repo.getSetting('pdf.fusenColor', null), // PDF の編集画面で次に貼る付箋の色（最後に選んだ色）
        studyTime: repo.getSetting('ui.studyTime', true) !== false, // 勉強時間を記録する（shared/study.js）
        notifications: repo.getSetting('ui.notifications', true) !== false, // OS の通知（新しい資料・ログインの必要・クイズの完成・同期の失敗）
        classMinutes: repo.getSetting('timetable.minutes', DEFAULT_MINUTES), // 授業の長さ（分。出席を聞く時刻。shared/attendance.js）
        calendarDismissed: repo.getSetting('calendar.dismissed', []), // ホームの「学年暦を入れる」案内を「この学期は入れない」にした学期の id
        openAtLogin: loginItem()
      },
      skin: {
        global: repo.getSetting('skin.global', CLASSIC_ID),
        templates: repo.listSkinTemplates(),
        stickers: repo.listStickers(),
        recent: repo.getSetting('skin.recentColors', []),
        introduced: repo.getSetting('skin.introduced', false)
      },
      stationery: stationeryState(repo.getSetting('stationery', null)), // 文房具：持ち物・筆箱の中身・ペンケース（shared/stationery.js）
      orders: repo.getSetting('stationery.orders', []), // ショップの注文の記録（新しい順。α 版はデモ決済）
      points: pointsState(repo.getSetting('points', null)), // アプリ内のポイント：残高・履歴（shared/points.js）
      lastSync: lastSync(repo),
      browser: ctx.browser ?? {state: 'pending', message: ''},
      status: ctx.status ?? '',
      jobs: repo.pendingJobs().map((j) => ({id: j.id, kind: j.kind, status: j.status})),
      presets: Object.keys(PERIOD_PRESETS),
      quizzes: Object.fromEntries(
        courses.map((c) => [
          c.id,
          (quizzesAll[c.id] ?? []).map(({source_json, course_id: _c, ...z}) => ({
            ...z,
            notes: JSON.parse(source_json ?? '{}').notes ?? []
          }))
        ])
      ),
      quiz: ctx.quiz ? {...ctx.quiz.status(), key: await ctx.quiz.keyInfo(), ...reviewSummary(ctx.quiz)} : null,
      dev: !app.isPackaged, // 開発中の起動（npm start）か。実験の区画など、配る版には出さないものの出し分けに使う
      version: app.getVersion(),
      dataDir: app.getPath('userData') // 設定の「情報」に出す（データの場所）
    };
  });
}
