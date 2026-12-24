// iPad（パソコンと同じ画面。docs/MOBILE.md §8）：パソコンの画面の窓口（preload の INVOKE）のうち、iPad で形を変えるもの。
// パソコン（main/mobile/pad.js）と iPad のページ（src/pad/bridge.js）の両方で使う。副作用なし

/** iPad からは使わない窓口と、そのときに出す言葉（パソコンのフォルダ・窓を開く、スマホ・iPad をつなぐ設定） */
export const PAD_DENY = {
  'settings.pickDownloadDir': '保存先のフォルダは、パソコンの画面で選んでください',
  'material.reveal': 'フォルダは、パソコンの画面で開いてください',
  'material.copyFile': 'ファイルのコピーは、パソコンの画面でしてください',
  'material.share': '共有は、パソコンの画面でしてください',
  'folder.reveal': 'フォルダは、パソコンの画面で開いてください',
  'shell.openRoot': 'フォルダは、パソコンの画面で開いてください',
  'app.openDataDir': 'フォルダは、パソコンの画面で開いてください',
  'app.openLogs': 'フォルダは、パソコンの画面で開いてください',
  'backup.openDir': 'フォルダは、パソコンの画面で開いてください',
  'mobile.enable': 'スマホ・iPad の設定は、パソコンの画面で変えてください',
  'mobile.pair': 'スマホ・iPad の追加は、パソコンの画面でしてください',
  'cloud.wipe': 'Google ドライブのデータは、パソコンの画面で消してください',
  'cloud.adoptIpad': 'ドライブのデータの取り込みは、パソコンの画面でしてください',
  'print.printers': '印刷は、iPad の印刷の画面からしてください',
  'print.run': '印刷は、iPad の印刷の画面からしてください'
};

/**
 * パソコンにつないだ iPad（LAN）からは受けない窓口。iPad のアプリが自分の中で動かすとき（パソコンなしで使う）は使える。
 * バックアップの読み込みはデータベースを丸ごと入れ替えるので、パソコンの画面でだけ受ける
 */
export const PAD_REMOTE_DENY = ['backup.importData', 'cloud.replace', 'lite.buy', 'lite.restore', 'lite.manage'];
export const PAD_REMOTE_DENY_MESSAGE = 'バックアップの読み込みは、パソコンの画面でしてください';
/** LAN の iPad から受けない操作ごとの言葉（ない操作は PAD_REMOTE_DENY_MESSAGE）。ドライブの置き換えは、パソコンなしで使う iPad では使う（docs/SYNC.md §14） */
const LITE_REMOTE = 'ライトの申し込みと管理は、パソコンの画面でしてください';
export const PAD_REMOTE_DENY_MESSAGES = {
  'cloud.replace': 'ドライブのデータの置き換えは、パソコンの画面でしてください',
  'lite.buy': LITE_REMOTE,
  'lite.restore': LITE_REMOTE,
  'lite.manage': LITE_REMOTE
};

/** パソコンのフォルダを選んで登録する（パソコンの選ぶ窓が要る） */
export const PAD_LINK_FOLDER =
  'パソコンのフォルダを登録するのは、パソコンの画面でしてください（新しいフォルダは iPad でも作れます）';

/**
 * iPad の側で受ける窓口：パソコンの選ぶ・保存する窓や、パソコンのアプリで開く代わりに、iPad でファイルを選ぶ・保存する・開く
 * （bridge.js。中身はそれぞれ PAD_EXTRA の窓口でやりとりする）
 */
export const PAD_LOCAL = [
  'material.upload',
  'material.open',
  'pdf.export',
  'pdf.printData',
  'term.readCalendar',
  'backup.export',
  'backup.import',
  'shell.openExternal',
  'stationery.model'
];

/** iPad だけが使う窓口（ファイルの中身を渡す・受ける。パソコンの画面にはない） */
export const PAD_EXTRA = [
  'material.data',
  'pdf.exportData',
  'term.readCalendarData',
  'backup.exportData',
  'backup.importData',
  'pdf.markStale',
  'pad.touchLog'
];

/**
 * 手のひらの見分け（触れた面の大きさ）：触れている間に、触れた範囲（PointerEvent の width・height。CSS のピクセル）の
 * 長いほうが一度でもこれ以上になったら、離すまで手のひらとみなす。指はおよそ 1〜2cm。指を取り違えないよう、はっきり大きい
 * ものだけにする。iPad が大きさを渡さない（いつも 1 などの小さな値）ときは、時間による見分けだけになる
 */
export const PALM_SIZE = 90;
/** 触れた面の大きさ：PointerEvent の幅・高さの長いほう（ないときは 0） */
export const contactSize = (e) => Math.max(Number(e?.width) || 0, Number(e?.height) || 0);

/** iPad とやりとりするファイル 1 つの大きさの上限（暗号化して JSON で運ぶので、iPad のメモリに収まる大きさに） */
export const PAD_FILE_MAX = 90 * 1024 * 1024;
/** 知らせを待つ長さ（この間に知らせがなければ空で返し、iPad はすぐ次を待つ） */
export const PAD_POLL_MS = 25_000;

/**
 * パソコンと iPad の一方で変えたら、もう一方の画面に「変わった」（state.changed）を知らせる。ただし次の窓口は知らせない：
 * 読むだけのもの、書き込みのたびに呼ぶもの（注釈・しおり・上書き保存・ノートのページ。それぞれ自分で知らせる）、
 * 終わったときに自分で知らせるもの（同期・クイズを作る）
 */
export const PAD_QUIET = new Set([
  'state.get',
  'search.query',
  'task.list',
  'task.suggest',
  'material.copyFile',
  'material.share',
  'study.add',
  'catalog.suggest',
  'sync.history',
  'annotation.memorize',
  'setup.detect',
  'import.list',
  'import.scan',
  'courses.list',
  'connection.savedLogin',
  'connection.login',
  'sync.run',
  'material.open',
  'material.reveal',
  'material.data',
  'folder.reveal',
  'folder.scan',
  'quiz.detectCli',
  'quiz.generate',
  'quiz.fromMasks',
  'quiz.questions',
  'quiz.review',
  'quiz.answer',
  'pdf.open',
  'pdf.asset',
  'pdf.export',
  'pdf.printData',
  'pdf.exportData',
  'pdf.save',
  'pdf.markStale',
  'pdf.textStyle',
  'note.addPage',
  'note.trial',
  'note.addScanPages',
  'note.removePage',
  'note.setHeader',
  'note.setPaper',
  'scan.remoteOpen',
  'scan.remoteState',
  'scan.remoteClose',
  'scan.remoteReply',
  'photo.add',
  'photo.data',
  'annotation.save',
  'annotation.remove',
  'annotation.list',
  'bookmark.save',
  'bookmark.remove',
  'settings.pickDownloadDir',
  'shell.openExternal',
  'shell.openRoot',
  'app.notices',
  'app.openDataDir',
  'app.openLogs',
  'app.relaunch',
  'term.readCalendar',
  'term.readCalendarData',
  'points.claimLogin',
  'backup.export',
  'backup.exportData',
  'backup.import',
  'backup.importData',
  'backup.openDir',
  'browser.install',
  'skin.recentColor',
  'skin.introduced',
  'sticker.data',
  'stationery.model',
  'mobile.status',
  'mobile.enable',
  'mobile.pair',
  'mobile.rename',
  'mobile.remove',
  'lite.status',
  'lite.manage',
  'cloud.status',
  'cloud.push',
  'cloud.pull',
  'cloud.link',
  'cloud.unlink',
  'cloud.unlock',
  'cloud.setPassphrase'
]);
