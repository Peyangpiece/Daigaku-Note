// 使う人（大学生・社会人）と使い方。使い方に合わせて、ホームの並び・セットアップの手順・設定の項目を整える。副作用なし。
// まだ選んでいない人（前の版から使っている人）は、今までどおり全部を出す

export const ROLES = {student: '大学生', worker: '社会人'};
export const isRole = (v) => Object.hasOwn(ROLES, v);

/** 使い方の候補（人ごと）。[鍵, 名前, ひとこと] */
export const USES = {
  student: [
    ['lms', '授業の資料を活用', 'パソコンの授業フォルダや、ダウンロードした授業の資料を授業ごとに整理する'],
    ['files', '自分のファイルで勉強', 'PDF に書き込み、フォルダで整理する'],
    ['review', '試験・復習', '資料からクイズを作って復習する']
  ],
  worker: [
    ['cert', '資格・試験の勉強', '教材に書き込み、クイズで復習する'],
    ['work', '仕事の資料の整理', 'パソコンのフォルダを登録して読む・書き込む'],
    ['course', '学び直し・講座', '講座の資料を回ごとにまとめる']
  ]
};

/** その人の使い方として正しい鍵だけを残す */
export function cleanUses(role, uses) {
  const keys = (USES[role] ?? []).map(([k]) => k);
  return [...new Set(Array.isArray(uses) ? uses : [])].filter((u) => keys.includes(u));
}

/** 中京大学の manabo のアドレス（manabo とつなぐ画面に最初から入れておく。v0.17.6） */
export const MANABO_URL = 'https://manabo.cnc.chukyo-u.ac.jp/';

/** 授業資料の自動取り込みを使える人（社会人には出さない。v0.17.6） */
export const importFor = (role) => role !== 'worker';

/** 大学名を比べる形（前後と途中の空白・全角半角の違いは見ない） */
const univKey = (university) =>
  String(university ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '');
/**
 * 大学の LMS とつなげる大学（本人が入れた大学名で選ぶ）。name は画面に出す LMS の名前、url はつなぐ画面に最初から入れておく URL。
 * LMS からの授業資料の自動取り込みは、中京大学の manabo だけ（v0.17.0。v0.32.3 で慶應義塾大学の K-LMS〔v0.27.2〕はやめた）
 */
export const LMS_SERVICES = [{id: 'manabo', name: 'manabo', url: MANABO_URL, test: (u) => /^中京大(学)?$/.test(u)}];
/** その大学でつなげる LMS（なければ null） */
/**
 * Mac App Store の版か（画面は window.daigaku.mas、main は process.mas。main/mas.js）。
 * App Store の版では大学の LMS との連携を出さない（ログインに使うブラウザを取り込んで動かすので、App Sandbox では使えない）
 */
export const appStore = () => !!(globalThis.window?.daigaku?.mas || globalThis.process?.mas);

/**
 * App Store で配る版か（iPad のアプリ：window.daigaku.pad、Mac App Store の版：mas）。App Store の審査に合わせて、
 * 試験中（α 版）の表示・有料の品・外の支払いの話を出さない（v0.46.2。審査の決まり 2.2・3.1.1）
 */
export const appStoreEdition = () =>
  !!(globalThis.window?.daigaku?.pad || globalThis.window?.daigaku?.mas || globalThis.process?.mas);

export const lmsFor = (university) =>
  appStore() ? null : (LMS_SERVICES.find((s) => s.test(univKey(university))) ?? null);

/**
 * 使い方から、出す機能を決める。
 * lms：大学の LMS との連携と同期（LMS_SERVICES の大学の学生で「授業の資料を活用」を選んだときだけ）。quiz：クイズと復習。
 * terms：学期（社会人は使わない）。foldersFirst：ホームで自分のフォルダを先に出す。
 * school：大学の授業のための機能（時間割・出席・曜日と時限・教室・担当教員・同じ大学の候補・大学名）。社会人には出さない（v0.44.0）
 */
export function features({role = null, uses = [], university = ''} = {}) {
  if (!isRole(role)) return {lms: !appStore(), quiz: true, terms: true, foldersFirst: false, school: true};
  const has = (u) => uses.includes(u);
  const lms = !appStore() && role === 'student' && has('lms') && !!lmsFor(university);
  return {
    lms,
    quiz: role === 'student' ? has('review') : has('cert'),
    terms: role === 'student',
    foldersFirst: role === 'worker' || !lms,
    school: role !== 'worker'
  };
}
