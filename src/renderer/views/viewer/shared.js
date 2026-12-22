// PDF の編集画面の定数と小さな補助（viewer.js と viewer/*.js が使う）
import * as pdfjs from '../../../../node_modules/pdfjs-dist/legacy/build/pdf.min.mjs';
import {ROUND_DEFAULTS} from '../../../shared/skin.js';
import {eraserArt} from '../../../shared/stationery.js';
import {DEFAULT_SIZE, MASK_COLOR, SIZE_MAX, SIZE_MIN} from '../../../shared/annotation.js';
import {cornersHtml} from '../../desk-tools.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  '../../../../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  import.meta.url
).href;
export const api = window.daigaku;
/** 画面の画素密度（dpr）を、ページの絵が MAX_CANVAS_PIXELS に収まるところまで下げる */
export const canvasScale = (vp, dpr) => {
  const px = vp.width * vp.height;
  return px > 0 ? Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / px)) : dpr;
};
export const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
export const clampZoom = (z) => Math.min(4, Math.max(0.25, z));
// 1 ページの絵（canvas）の画素数の上限。拡大 4 倍 × Retina で A4 が 5,700 万画素（約 228 MB）になるのを防ぐ。
// 超えるときは描く解像度を落とし、CSS で大きさを合わせる（pdf.js の maxCanvasPixels と同じ考え）
// iPad（パソコンと同じ画面）は 1 枚あたり 8 百万画素まで：大きな絵は描くのも、拡大・縮小の間に GPU へ送るのも重く、
// 拡大したあとのピンチ・スクロール・ペンが遅れていた（iPad の画面の細かさなら、拡大しても文字はつぶれない）
export const MAX_CANVAS_PIXELS = (window.daigaku?.pad ? 8 : 16) * 1024 * 1024;
export const FILE_SAVE_DELAY = 3000; // 最後に触ってから、ファイルに上書き保存するまで（ms）
// 注釈を保存してからファイルを上書きするまで（ms）。続けて書いている間は待つ
export const PINCH_IDLE = 180;
// ピンチの指が止まってから描き直すまで（ms）
export const NOTE_DEFAULT_PEN = {type: 'pen', color: '#2b2b2b', width: 1.1};
// 筆箱のボールペンを持っていないときのメモの手書き（黒の 0.5 相当）
export const PINCH_SPEED = 0.01;
// wheel の deltaY 1 あたりの拡大率の変化（指数）
export const FONT = "'Hiragino Kaku Gothic ProN', 'Hiragino Sans', sans-serif";
// styles/viewer.css の .anno-text と同じ
// OS に合わせた表記（SPEC §9）：Mac では ⌘、Windows・Linux では Ctrl。フォント名も Mac 以外ではヒラギノは入っていないので「標準のゴシック」
export const IS_MAC = /Mac/i.test(navigator.platform);
export const MOD = IS_MAC ? '⌘' : 'Ctrl';
export const key = (...parts) => (IS_MAC ? parts.join('') : parts.join('+'));
// key('⇧', MOD, 'Z') → ⇧⌘Z ／ Shift+Ctrl+Z
export const SHIFT = IS_MAC ? '⇧' : 'Shift';
export const FONT_LABEL = IS_MAC ? 'ヒラギノ角ゴ' : '標準のゴシック';
/** 行の字の上下（覆う範囲）と、その行をなぞったとみなす上下 */
export const lineOf = (items) => ({
  top: Math.min(...items.map((it) => it.top)),
  bottom: Math.max(...items.map((it) => it.bottom)),
  hitTop: Math.min(...items.map((it) => it.hitTop)),
  hitBottom: Math.max(...items.map((it) => it.hitBottom))
});
/** 文字隠しを横になぞっているか：上下の動きが小さいか、指が行の字の高さの中にとどまっている（行の字の縦幅を超えなければ、行のマーカーのまま） */
export const isFlat = (d, line) =>
  Math.abs(d.y1 - d.y0) < 12 || (!!line && d.y1 >= line.hitTop && d.y1 <= line.hitBottom);
export const LINE_HEIGHT = 1.4;
// styles/viewer.css の .anno-text と同じ
export const EXPORT_PX_PER_PT = 4;
// 書き出す文字入れの画像の細かさ（1pt = 4px、288dpi）
export const HISTORY_MAX = 200;
export const MASK_HEX = MASK_COLOR;
// 文字隠しの既定の色（shared/annotation.js）
// 付箋（インデックス）：pt。ページに重なる所（OVER）は薄く、はみ出す所は濃い色に言葉
export const INDEX_W = 44;
export const INDEX_H = 16;
export const INDEX_OVER = 14;
export const INDEX_GAP = 4;
// 続けて貼るときの間
export const INDEX_COLORS = ['#f28b82', '#fbbc04', '#fff475', '#ccff90', '#a7ffeb', '#aecbfa', '#d7aefb', '#fdcfe8'];
export const ERASER_PX = 9;
// 消しゴムの半径（画面の px）
export const SVG_NS = 'http://www.w3.org/2000/svg';
/** 文字入れの揃え（左・中央・右）のボタン。線の長さで揃え方を見せる */
const ALIGN_BUTTONS = [
  ['left', '左揃え', [2, 2, 2], [12, 8, 10]],
  ['center', '中央揃え', [2, 4, 3], [12, 8, 10]],
  ['right', '右揃え', [2, 6, 4], [12, 8, 10]]
]
  .map(
    ([v, label, xs, ws]) =>
      `<button type="button" data-align="${v}" aria-pressed="false" title="${label}" aria-label="${label}"><svg viewBox="0 0 16 14" aria-hidden="true"><path d="${xs.map((x, i) => `M${x} ${3 + i * 4}h${ws[i]}`).join('')}" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>`
  )
  .join('');
export const DRAW_TOOLS = ['ink', 'line', 'eraser'];
// なぞって書く道具（注釈の上でも書く。動かさない）
export const TEXT_COLORS = ['#2b2b2b', '#d93025', '#1a73e8', '#188038', '#e37400', '#9334e6', '#c2185b', '#ffffff'];
// 付箋は 6 色（tokens.css の --c1〜--c6 の明るい側の値）。既定は授業の色
// PDF のメモ（付箋）の色：授業ページの付箋と同じ 5 色（着せ替えで変えられる）
export const NOTE_COLORS = ROUND_DEFAULTS;
export const COURSE_HEX = [
  null,
  '#f6c445',
  '#f28b82',
  '#7fd1ae',
  '#8ab4f8',
  '#c58af9',
  '#ffab70',
  '#6fd3e6',
  '#f7a1c4'
];
export const COLOR_NAMES = {
  '#2b2b2b': '黒',
  '#d93025': '赤',
  '#1a73e8': '青',
  '#188038': '緑',
  '#e37400': '橙',
  '#9334e6': '紫',
  '#c2185b': '濃い桃',
  '#ffffff': '白',
  '#f6c445': '黄',
  '#f28b82': '赤',
  '#7fd1ae': '緑',
  '#8ab4f8': '青',
  '#c58af9': '紫',
  '#ffab70': '橙'
};
export const clampSize = (v) => Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(Number(v) * 2) / 2 || DEFAULT_SIZE));
/** pdf.js が要る補助データ（CMap など）をメインから受け取る。file:// を直接読まない */
export class IpcBinaryDataFactory {
  async fetch({kind, filename}) {
    const r = await api['pdf.asset']({kind, filename});
    if (r?.error) throw new Error(r.error);
    return r.bytes;
  }
}
export const swatches = (colors, name) =>
  colors
    .map(
      (c) =>
        `<button type="button" class="swatch" data-${name}="${c}" style="--swatch: ${c}" title="${COLOR_NAMES[c] ?? c}" aria-label="${COLOR_NAMES[c] ?? c}"></button>`
    )
    .join('');
export const BAR = `
  <h2 class="sr-only" data-v="title">PDF</h2>
  <div class="viewer-bar" role="toolbar" aria-label="PDF の編集">
    <button type="button" class="btn-back" data-v="back">授業</button>
    <button type="button" class="btn-back" data-v="note-back" hidden title="ノートを開いてきた資料へ戻る">資料</button>
    <span class="viewer-bar__name" data-v="name"></span>
    <div class="seg" role="group" aria-label="ツール">
      <button type="button" data-tool="select" title="選択・移動（Esc）">選択</button>
      <button type="button" data-tool="text" title="文字入れ（${key(MOD, 'T')}）。箱のふち（すぐ外側）を押して動かす">文字</button>
      <button type="button" data-tool="note" title="コメント（${key(MOD, 'M')}）">コメント</button>
      <button type="button" data-tool="ai" class="viewer-bar__ai" title="AI ペン：わからない所を囲むか、下に線を引くと Palette AI に聞けます（パソコンはマウスの長押しでも囲めます）">AI ペン</button>
    </div>
    <button type="button" class="viewer-bar__held" data-v="held" hidden title="選択に戻る（Esc）"><span class="viewer-bar__held-dot" aria-hidden="true"></span><span data-v="held-name"></span><span class="ico ico--close" aria-hidden="true"></span></button>
    <div class="viewer-bar__toggles" role="group" aria-label="出す・しまう">
    <div class="viewer-bar__bookmarks">
      <button type="button" data-v="bookmarks" aria-expanded="false" aria-haspopup="true" title="付箋の一覧（${key(SHIFT, MOD, 'D')} で今の場所に貼る）">付箋</button>
      <div class="bookmark-panel" data-v="bookmark-panel" hidden>
        <div class="bookmark-panel__head">
          <strong>付箋</strong>
          <button type="button" class="btn btn--small" data-v="bookmark-add" title="いま見ている場所に付箋を貼る（${key(SHIFT, MOD, 'D')}）"><span class="ico ico--plus" aria-hidden="true"></span><span class="lbl">ここに付箋</span></button>
        </div>
        <div class="bookmark-panel__colors" data-v="fusen-colors" role="group" aria-label="付箋の色"></div>
        <ul class="bookmark-panel__list" data-v="bookmark-list"></ul>
      </div>
    </div>
    </div>
    <div class="viewer-bar__history">
      <button type="button" data-v="undo" disabled title="取り消す（${key(MOD, 'Z')}）" aria-label="取り消す"><span class="ico ico--undo" aria-hidden="true"></span></button>
      <button type="button" data-v="redo" disabled title="やり直す（${key(SHIFT, MOD, 'Z')}）" aria-label="やり直す"><span class="ico ico--redo" aria-hidden="true"></span></button>
    </div>
    <button type="button" class="btn btn--small btn--danger btn--quiet" data-v="delete" hidden title="選んだ注釈を消す（Delete）"><span class="ico ico--trash" aria-hidden="true"></span><span class="lbl">消す</span></button>
    <button type="button" class="btn btn--small" data-v="rotate" hidden title="選んだ写真を右へ 90° 回す" aria-label="写真を右へ回す"><span class="ico ico--rotate" aria-hidden="true"></span><span class="lbl">回す</span></button>
    <button type="button" class="viewer-bar__find" data-v="find" title="PDF の中の文字と、書き込んだ文字（文字入れ・コメント・メモ）を探す（${key(MOD, 'F')}）"><span class="ico ico--search" aria-hidden="true"></span><span class="lbl">検索</span></button>
    <button type="button" class="viewer-bar__find" data-v="anki" aria-pressed="false" hidden>暗記</button>
    <button type="button" class="viewer-bar__find" data-v="photo" title="写真を貼る（${key(MOD, 'V')}・ドラッグでも）"><span class="ico ico--camera" aria-hidden="true"></span><span class="lbl">写真</span></button>
    <button type="button" class="viewer-bar__find" data-v="spread" aria-pressed="false" title="片開き（1 ページずつ）と見開き（2 ページずつ横に並べる）を切り替える"><span class="ico ico--page" aria-hidden="true"></span><span class="lbl">片開き</span></button>
    <button type="button" class="btn btn--small" data-v="notebook" hidden title="この回のノートを開く（なければ作る）"><span class="ico ico--notebook" aria-hidden="true"></span><span class="lbl">ノート</span></button>
    <button type="button" class="btn btn--small" data-v="note-pdfs" hidden aria-haspopup="menu" title="この回の PDF の資料を開く・ノートの横に並べる"><span class="ico ico--document" aria-hidden="true"></span><span class="lbl">資料</span></button>
    <button type="button" class="btn btn--small" data-v="note-side" hidden title="この回のノートを横に並べて開く"><span class="ico ico--side" aria-hidden="true"></span><span class="lbl">横に並べる</span></button>
    <span class="viewer-bar__spacer"></span>
    <div class="viewer-bar__nav">
    <label class="viewer-bar__page">
      <input type="number" data-v="page" min="1" value="1" aria-label="ページ" /><span data-v="page-count">/ 1</span>
    </label>
    <div class="viewer-bar__zoom">
      <button type="button" data-v="zoom-out" aria-label="縮小"><span class="ico ico--minus" aria-hidden="true"></span></button>
      <span data-v="zoom-label">100%</span>
      <button type="button" data-v="zoom-in" aria-label="拡大"><span class="ico ico--plus" aria-hidden="true"></span></button>
      <button type="button" data-v="fit" aria-label="ページ幅に合わせる"><span class="ico ico--fit" aria-hidden="true"></span><span class="lbl">ページ幅</span></button>
    </div>
    </div>
    <button type="button" class="muted viewer-bar__status" data-v="status" aria-live="polite" title="変更は自動で上書き保存します（${key(MOD, 'S')} ですぐに保存）"></button>
    <button type="button" class="viewer-bar__export" data-v="export" title="注釈を描き込んで印刷する（${key(MOD, 'P')}）。文字隠しのマーカーは水色のまま刷るので、赤シートで隠れます"><span class="ico ico--print" aria-hidden="true"></span><span class="lbl">印刷…</span></button>
    <div class="viewer-bar__help">
      <button type="button" data-v="help" aria-expanded="false" aria-haspopup="true" title="操作の一覧（${key(MOD, '/')}）" aria-label="操作の一覧"><span class="ico ico--help" aria-hidden="true"></span><span class="lbl">操作</span></button>
      <div class="help-panel" data-v="help-panel" hidden>
        <strong>キーボードの操作</strong>
        <dl>
          <dt>${key(MOD, 'T')}・${key(MOD, 'M')}</dt><dd>文字入れ・コメント</dd>
          <dt>${key(MOD, '1')}〜${key(MOD, '6')}</dt><dd>筆箱の 1〜6 本目のペン（多機能ペンは、もう一度押すと次の芯に回る）</dd>
          <dt>${key(MOD, 'K')}・${key(MOD, 'E')}</dt><dd>文字隠しペン・消しゴム</dd>
          <dt>${key(MOD, 'B')}</dt><dd>太字（文字入れを選んでいるとき）</dd>
          <dt>${key(MOD, 'D')}</dt><dd>電卓（ポーチの中）を出す・しまう</dd>
          <dt>${key(SHIFT, MOD, 'D')}</dt><dd>今の場所に付箋</dd>
          <dt>${key(SHIFT, MOD, 'N')}</dt><dd>ノートにページを足す（最後のページの下のほうに書いても足します）</dd>
          <dt>${key(MOD, 'R')}</dt><dd>赤シート（ポーチの中）を出す・しまう</dd>
          <dt>Tab・Enter</dt><dd>注釈を順に選ぶ・選んだ文字を直す／コメントを開く</dd>
          <dt>Delete</dt><dd>選んだ注釈を消す</dd>
          <dt>Esc</dt><dd>選択をやめて選択ツールへ</dd>
          <dt>${key(MOD, 'F')}</dt><dd>PDF の中の文字を探す（Enter で次、Shift＋Enter で前）</dd>
          <dt>暗記モード</dt><dd>Space で答えを見る、→ で「覚えた」、← で「まだ」、Esc でおわる</dd>
          <dt>${key(MOD, 'Z')}・${key(SHIFT, MOD, 'Z')}</dt><dd>取り消す・やり直す</dd>
          <dt>${key(MOD, 'S')}・${key(MOD, 'P')}</dt><dd>すぐに保存（ふだんは自動）・印刷</dd>
          <dt>${key(MOD, 'C')}・${key(MOD, 'X')}・${key(MOD, 'V')}</dt><dd>選んだ注釈のコピー・切り取り・貼り付け（ほかの PDF・ノートにも貼れる）</dd>
          <dt>${key(MOD, 'A')}・Shift＋クリック</dt><dd>注釈を全部選ぶ・選ぶものを足す（選択の道具で空いた所をなぞっても囲んで選べる）</dd>
          <dt>${key(MOD, '/')}</dt><dd>この一覧を出す・しまう</dd>
          <dt>ピンチ・${MOD}＋ホイール</dt><dd>拡大・縮小</dd>
          <dt class="muted">文字を打っている間</dt><dd class="muted">ショートカットは効きません（1 文字のショートカットはありません）</dd>
        </dl>
        <p class="help-panel__note">変更は自動で保存されます（右上の「保存しました」が目印）。赤シートは、マーカーのところを黒く隠し、赤い字・赤ペンの線を見えなくします。</p>
        <p class="help-panel__note">ペンの横のボタン（Surface のペンなど）：1 回押すと筆箱の次のペン、2 回続けて押すと前のペン、長く押すと消しゴム。</p>
        <p class="help-panel__note">画面の四隅：左上にシール帳、左下に素材、右上に筆箱、右下にポーチ（赤シート・電卓・メモ帳）。端のつまみを押すか、マウスを画面の端へ動かすと出ます。</p>
        <strong>ペンの使い方</strong>
        <dl>
          <dt>書き終わりで止める</dt><dd>ペン先を離さずに少し止めると、直線・円・四角形・矢印などに直します（そのまま動かすと書いた線に戻ります。筆箱の「図形に直す」で切れます）</dd>
          <dt>投げ縄ペン</dt><dd>囲むと選べます。中をつかんで動かす・右下のつまみで大きさ・上の帯で色・コピー・複製・消す。コピーしたものは下の帯の「貼り付け」（${key(MOD, 'V')}）でほかのページ・ノートにも貼れます</dd>
          <dt>AI ペン</dt><dd>わからない所を囲むか、下に線を引くと、Palette AI に聞けます。大まかに囲めば、中の字・図・手書きにぴったり合わせます（パネルの「囲んだとおりに戻す」で元の範囲）。パソコンは、選択のままマウスを長押ししてから動かしても囲めます。答えは資料を優先し、足りない所は一般的な知識やウェブ検索で補います（［一般］の印）</dd>
          <dt>コメントにペンで書く</dt><dd>開いたコメントにペンで書き始めると、そのまま手書きになります</dd>
        </dl>
      </div>
    </div>
  </div>
  <div class="viewer-sub" data-v="sub" role="toolbar" aria-label="道具の設定" hidden>
    <div class="viewer-bar__group viewer-sub__group" data-group="text" hidden>
      <span class="viewer-bar__font">${FONT_LABEL}</span>
      <label class="viewer-bar__size">サイズ<input type="number" data-v="size" min="${SIZE_MIN}" max="${SIZE_MAX}" step="0.5" />pt</label>
      <button type="button" class="viewer-bar__bold" data-v="bold" aria-pressed="false" title="太字（${key(MOD, 'B')}）">B</button>
      <span class="viewer-bar__align" role="group" aria-label="揃え">${ALIGN_BUTTONS}</span>
      <span class="swatches" title="打っている途中で文字を選んでから色を押すと、その文字だけ色が変わります">${swatches(TEXT_COLORS, 'text-color')}</span>
      <input type="color" data-v="text-custom" title="ほかの色" aria-label="文字のほかの色" />
    </div>
    <div class="viewer-bar__group viewer-sub__group" data-group="note" hidden>
      <span class="muted">コメントの色</span>
      <span class="swatches">${swatches(NOTE_COLORS, 'note-color')}</span>
      <input type="color" data-v="note-custom" title="ほかの色" aria-label="コメントのほかの色" />
    </div>
    <div class="viewer-bar__group viewer-sub__group" data-group="lasso" hidden>
      <span class="muted">投げ縄ペン</span>
      <button type="button" class="btn btn--small" data-v="lasso-paste" title="コピーしたものを、見ているページに貼る（${key(MOD, 'V')}）">貼り付け</button>
    </div>
    <div class="viewer-bar__group viewer-sub__group viewer-bar__refills" data-group="refill" role="group" aria-label="多機能ペンの芯" hidden></div>
    <div class="viewer-bar__group viewer-sub__group viewer-bar__sizes" data-group="pensize" role="group" aria-label="ペンの太さ" hidden></div>
    <div class="viewer-bar__group viewer-sub__group viewer-find" data-group="find" role="search" hidden>
      <input type="search" class="input viewer-find__q" data-v="find-q" placeholder="PDF の中を検索" aria-label="PDF の中を検索" />
      <span class="muted viewer-find__count" data-v="find-count" aria-live="polite"></span>
      <button type="button" data-v="find-prev" title="前（Shift＋Enter）" aria-label="前の場所"><span class="ico ico--up" aria-hidden="true"></span></button>
      <button type="button" data-v="find-next" title="次（Enter）" aria-label="次の場所"><span class="ico ico--down" aria-hidden="true"></span></button>
      <button type="button" data-v="find-close" title="検索を閉じる（Esc）" aria-label="検索を閉じる"><span class="ico ico--close" aria-hidden="true"></span></button>
    </div>
    <div class="viewer-bar__group viewer-sub__group viewer-anki" data-group="anki" role="group" aria-label="暗記モード" hidden>
      <strong>暗記</strong>
      <span class="viewer-anki__run" data-v="anki-run">
        <span class="muted viewer-anki__count" data-v="anki-count" aria-live="polite"></span>
        <button type="button" data-v="anki-show" aria-pressed="false" title="答えを見る・隠す（Space）">答えを見る</button>
        <button type="button" class="viewer-anki__ok" data-v="anki-ok" title="覚えた（→・Enter・1）">覚えた</button>
        <button type="button" class="viewer-anki__ng" data-v="anki-ng" title="まだ（←・2）">まだ</button>
      </span>
      <span class="viewer-anki__done" data-v="anki-done" hidden>
        <span data-v="anki-result" aria-live="polite"></span>
        <button type="button" class="btn btn--small btn--primary" data-v="anki-again"></button>
      </span>
      <button type="button" data-v="anki-end" title="暗記モードをやめる（Esc）">おわる</button>
    </div>
  </div>
  <aside class="fude-side is-tucked" data-v="side" data-corner="fude" aria-label="筆箱">
    <button type="button" class="fude-side__tab" data-corner-tab="fude" aria-expanded="false" title="筆箱を出す" aria-label="筆箱を出す"><span>筆箱</span></button>
    <div class="fude-side__head"><strong>筆箱</strong><span class="muted" data-v="case-name"></span><button type="button" class="fude-side__pin" data-v="pin" aria-pressed="false" title="開いたままにする（窓が広いときだけ。PDF は左に寄せて小さくします）">開いたまま</button></div>
    <div class="fude-side__case" data-v="slots" role="group" aria-label="筆箱のペン（${key(MOD, '1')}〜${key(MOD, '6')}）"></div>
    <button type="button" class="fude-side__eraser" data-tool="eraser" title="消しゴム（${key(MOD, 'E')}）">
      ${eraserArt()}
      <span>消しゴム</span>
    </button>
    <div class="fude-side__swap">
      <button type="button" class="btn btn--small" data-v="case" aria-expanded="false" aria-haspopup="true">ペンを入れ替える</button>
      <div class="case-panel" data-v="case-panel" hidden></div>
    </div>
    <div class="fude-side__opts">
      <button type="button" class="fude-side__pin" data-v="shape-snap" aria-pressed="true" title="ペン先を離さずに止めると、書いた線を直線・円・四角形・矢印などに直します">図形に直す</button>
    </div>
  </aside>
${cornersHtml()}
  <div class="viewer-pages" data-v="pages"><p class="muted">読み込み中…</p></div>`;
