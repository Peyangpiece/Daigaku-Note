// 画面の土台（DESIGN-M0 §10）。経路：#/setup（初回）・#/（ホーム）・#/course/<id>・#/viewer/<資料 id>・#/settings・#/settings/term・#/settings/lms（LMS とつなぐ）
// ホーム（フォルダのグリッド）・授業（資料一覧）・PDF ビューア（文字入れ・付箋・文字隠し）・クイズ・設定・セットアップ。
import {appStoreEdition, features} from '../shared/profile.js';
import {officeKind} from '../shared/office.js';
import {
  confirmDialog,
  dismissNavigateToasts,
  esc,
  isTyping,
  progressText,
  promptDialog,
  textDialog,
  toast
} from './ui-kit.js';
import {canRename, navigate, reload, setHooks, state} from './store.js';
// 以前は app.js が持っていたもの。画面（views）は ui-kit.js と store.js を直接読む
export {esc, jaWrap, isTyping, confirmDialog, promptDialog, textDialog, toast, progressText} from './ui-kit.js';
export {state, navigate, reload, refresh, canRename} from './store.js';
import {importRoundOptions, renderHome} from './views/home.js';
import {renderTimetable} from './views/timetable.js';
import {openExamDialog} from './views/exam.js';
import {IDLE_SEC, TICK_SEC, createStudyMeter} from '../shared/study.js';
import {closeSkinPicker, openSkinPicker, renderKisekae} from './views/kisekae.js';
import {renderFudebako} from './views/fudebako.js';
import {pt} from '../shared/points.js';
import {policyText} from '../shared/policy.js';
import {applySkin, setStickerReload, skinOf, stickerLayer, watchTheme} from './skin.js';
import {placesOf, renderCourse} from './views/course.js';
import {eachText, renderFolder, renderFolderNew} from './views/folder.js';
import {renderSettings} from './views/settings.js';
import {leaveSearch, mountSearch, renderSearch, searchFor} from './views/search.js';
import {renderSetup, resetSetup} from './views/setup.js';
import {renderTerm, resetTerm} from './views/term.js';
import {
  leaveQuiz,
  leaveQuizEdit,
  quizAction,
  quizEditAction,
  quizEditInput,
  quizKey,
  quizSubmitAsk,
  quizSubmitNum,
  renderQuiz,
  renderQuizEdit,
  renderQuizzes
} from './views/quiz.js';
// PDF の編集画面（pdf.js 本体 0.5 MB を含む）は、開くときに読む（起動を軽くする）。最初の描画のあとに裏で読み始める
let viewerMod = null;
const loadViewer = () =>
  viewerMod ? Promise.resolve(viewerMod) : import('./views/viewer.js').then((m) => (viewerMod = m));
import {watchModels} from './model3d.js';
import {isReordering, startReorder} from './reorder.js';
import './swipe.js'; // トラックパッドの 2 本指の横スワイプで戻る・進む
import {
  notePaperList,
  askNoteName,
  paperChoices,
  roundNotes,
  openNotebook,
  openNotebookSide,
  openSplit,
  removeNote,
  setNotePaper
} from './notebook.js';
import {TRIAL_ID, closeNoteTry} from './views/notebook-try.js';
import {openScan} from './scan-dialog.js';
import {deskRoute} from './desk.js'; // クイズ・ホームの四隅の道具（筆箱・ポーチ・シール帳・素材）

const api = window.daigaku;
// iPad では、パソコンでしか動かないもの（data-pc-only）を出さない（components.css）
if (api?.pad) document.documentElement.dataset.pad = '';
// Mac App Store の版（main/mas.js）では、App Sandbox で使えないもの（data-mas-hide）を出さない（components.css）
if (api?.mas) document.documentElement.dataset.mas = '';
let viewer = null; // 開いている PDF ビューア。状態が変わっても描き直さない
// 窓の中に並べた画面（#/split の左右の iframe。SPEC §8.6）：PDF の編集画面だけを出す。
// 「閉じる」は並べるのをやめて、もう片方を窓いっぱいにする（親の画面に知らせる）。ログインボーナス・着せ替えの知らせは親の画面だけで出す
const EMBED = new URLSearchParams(location.search).get('pane') === 'embed' && window.parent !== window;
if (EMBED) document.documentElement.dataset.pane = 'embed';

// ログインボーナス（その日に初めて開いたとき 1 回。shared/points.js）。起動のあと 1 回だけ main に頼む。初回のセットアップの上には出さない
let loginClaimed = false;
async function claimLoginBonus() {
  if (EMBED || loginClaimed || location.hash.startsWith('#/setup')) return;
  loginClaimed = true;
  const r = await api['points.claimLogin']().catch(() => null);
  if (!r || r.error) return;
  state.data.points = r.points;
  // 知らせは出さない（ノートを開いた瞬間は静かに。v0.26.1）。上のポイントの数だけを新しくする
  if (r.gained > 0) head();
}

// 状態を読み直したあと（store.js の reload）：テーマ → 描き直し → ログインボーナス → 着せ替えの知らせ
setHooks({
  render,
  afterLoad: async () => {
    applyTheme();
    render();
    await claimLoginBonus();
  }
});

function applyTheme() {
  const s = state.data?.settings ?? {};
  document.documentElement.dataset.theme = s.theme === 'system' ? '' : s.theme;
  document.documentElement.dataset.rules = s.rules ?? 'normal';
  applySkin(state.data); // 着せ替えのノート（紙の種類・色。SPEC-KISEKAE）
}
watchTheme(
  () => state.data,
  () => render()
);
setStickerReload(() => render()); // シールの画像が届いたら描き直す
watchModels(); // 文房具の 3D モデル（画面に出たときに描く）

function head() {
  const d = new Date();
  document.getElementById('head-date').textContent =
    `${d.getMonth() + 1}月${d.getDate()}日（${'日月火水木金土'[d.getDay()]}）`;
  const terms = state.data?.terms ?? [];
  // 今の学期はメインと同じ決め方（期間の重なる学期では短いほう。shared/term.js の currentTerm）
  const term = terms.find((t) => t.id === state.data?.currentTermId) ?? terms.at(-1);
  // 学期を使わない人（社会人）には学期名を出さない
  const useTerms = features(state.data?.settings ?? {}).terms;
  document.getElementById('head-term').textContent = term && useTerms ? `${term.year} ${term.label}` : '';
  // 時間割は大学の授業のためのもの。社会人には上のボタンを出さない（v0.44.0）
  for (const b of document.querySelectorAll('.topnav [data-nav="timetable"]'))
    b.hidden = !features(state.data?.settings ?? {}).school;
  // ポイントの残高：ホームと復習（ポイントをためる画面）で上に出す。押すと残高・もらい方・履歴のページ
  const route = location.hash.replace(/^#/, '') || '/';
  const chip = document.getElementById('head-points');
  const balance = state.data?.points?.balance ?? 0;
  chip.hidden = !(route === '/' || route.startsWith('/review') || route.startsWith('/quizzes'));
  chip.innerHTML = `${COIN}<b>${balance.toLocaleString('ja-JP')}</b> pt`;
  chip.setAttribute('aria-label', `ポイント（${pt(balance)}）。押すと、もらい方と履歴を見られます`);
  chip.title = 'ポイント：書き込む・資料を読む・復習するとたまります。持ち物のショップで使えます';
}
// 上の固定ボタンの実際の幅を、上余白の右の空き（--topnav-w）にする。文字の大きさ・数の札で幅が変わっても重ならない
// 窓が狭くてアプリ名・ポイントと 1 行に収まらないときは、上のボタンをアプリ名の下の段に下ろす（head-stacked。v0.17.5）
const topnav = document.querySelector('.topnav');
if (topnav) {
  const fit = () => {
    const w = Math.ceil(topnav.getBoundingClientRect().width);
    document.documentElement.style.setProperty('--topnav-w', `${w}px`);
    const head = document.querySelector('.notebook-head');
    const used = [...(head?.querySelectorAll('h1, #head-points:not([hidden])') ?? [])].reduce(
      (n, el) => n + el.getBoundingClientRect().width + 24,
      0
    );
    // 左右の余白（--space-6 の 2 つ分）とすき間 16px
    const space = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--space-6')) || 48;
    document.documentElement.classList.toggle('head-stacked', used + w + space * 2 + 16 > window.innerWidth);
  };
  new ResizeObserver(fit).observe(topnav);
  window.addEventListener('resize', fit);
  const points = document.getElementById('head-points');
  if (points) new MutationObserver(fit).observe(points, {attributes: true, attributeFilter: ['hidden']});
}
/** ポイントの印（筆箱のショップの札と同じ） */
const COIN =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="#f5c542" stroke="#b8860b" stroke-width="1.6"/><text x="12" y="16.2" text-anchor="middle" font-size="11" font-weight="700" fill="#7a5600" font-family="sans-serif">P</text></svg>';

// 描き直しても入力中の値・フォーカス・スクロールが消えないように、同じ画面の描き直しでは控えて戻す
const keyOf = (el) =>
  el.id
    ? `#${el.id}`
    : el.dataset?.action
      ? `${el.dataset.action}|${el.dataset.id ?? el.dataset.route ?? el.dataset.courseId ?? ''}|${el.dataset.full ?? ''}`
      : null;
function snapshot(view) {
  // data-form（どの記録の入力欄か）が変わった欄は戻さない（例：学期の編集で別の学期を選び直したとき）
  const form = (el) => el.closest('[data-form]')?.dataset.form ?? '';
  const fields = [...view.querySelectorAll('input[id], select[id], textarea[id], details[id]')].map((el) => [
    el.id,
    el.tagName === 'DETAILS' ? el.open : el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value,
    form(el)
  ]);
  const radios = [...view.querySelectorAll('input[type=radio]:checked')].map((el) => [el.name, el.value]);
  const active = view.contains(document.activeElement) ? document.activeElement : null;
  // 打っている欄のカーソルの位置（選んでいる範囲）も覚える。描き直したあと末尾に飛ばないように
  let sel = null;
  try {
    if (active && typeof active.selectionStart === 'number')
      sel = [active.selectionStart, active.selectionEnd, active.selectionDirection];
  } catch {
    sel = null; // 選択を持たない種類の input（number など）
  }
  return {fields, radios, focus: active && keyOf(active), sel, scroll: window.scrollY};
}
function restore(view, snap) {
  for (const [id, v, f] of snap.fields) {
    const el = document.getElementById(id);
    if (!el || el.dataset.keep === 'off' || (el.closest('[data-form]')?.dataset.form ?? '') !== f) continue;
    if (el.tagName === 'DETAILS') el.open = v;
    else if (el.type === 'checkbox') el.checked = v;
    else if (el.type !== 'radio' && el.type !== 'file') el.value = v;
  }
  for (const [name, value] of snap.radios)
    [...view.querySelectorAll('input[type=radio]')].find((el) => el.name === name && el.value === value)?.click();
  if (snap.focus) {
    const el = [...view.querySelectorAll('[id], [data-action]')].find((x) => keyOf(x) === snap.focus);
    el?.focus({preventScroll: true});
    if (el && snap.sel)
      try {
        el.setSelectionRange(...snap.sel);
      } catch {
        // 選択を持たない欄
      }
  }
  window.scrollTo(0, snap.scroll);
}

// 日本語の変換中（IME）に画面を描き直すと、変換が切れる（欄ごと作り直すため）。
// 変換中は、同じ画面の描き直し（クイズを作る進み具合・同期の知らせなど）を変換が終わるまで待たせる
let composing = false;
let deferred = false;
document.addEventListener('compositionstart', () => (composing = true), true);
document.addEventListener(
  'compositionend',
  () => {
    composing = false;
    // compositionend のあとに確定した文字の input が来るので、そのあとで描き直す
    if (deferred) setTimeout(() => deferred && !composing && render());
  },
  true
);

let lastRoute = null;
function render() {
  if (!state.data) return;
  head();
  const view = document.getElementById('view');
  const route = location.hash.replace(/^#/, '') || '/';
  const app = document.getElementById('app');
  // 編集画面：紙（罫線・余白の縦線）はホームと同じものを窓いっぱいに敷く（拡大して横にはみ出しても途切れない）。
  // アプリ全体の拡大は 100% にする（PDF だけを拡大し、ツールバーや背景は拡大しない）
  // 上の固定ボタン（ホーム・復習・設定）：今いる画面を押した状態に。復習には今日の問題数
  for (const b of document.querySelectorAll('.topnav [data-nav]'))
    b.setAttribute(
      'aria-current',
      (
        b.dataset.nav === 'home'
          ? route === '/'
          : b.dataset.nav === 'quiz'
            ? /^\/(quiz|review)/.test(route) // クイズの一覧・解く画面・今日の復習
            : route.startsWith(`/${b.dataset.nav}`)
      )
        ? 'page'
        : 'false'
    );
  const due = state.data.quiz?.reviewDue ?? 0;
  const count = document.getElementById('nav-review-count');
  if (count) {
    count.textContent = due ? String(due) : '';
    count.hidden = !due;
    count.parentElement.setAttribute('aria-label', due ? `クイズ（今日の復習 ${due} 問）` : 'クイズ');
  }
  deskRoute(route); // クイズ・ホームでは四隅の道具を出す（編集画面は自分で持つ）
  const inViewer = route.startsWith('/viewer/') || route.startsWith('/split/');
  app.classList.toggle('paper--viewer', inViewer);
  document.documentElement.classList.toggle('paper-canvas', inViewer);
  api.appZoom(inViewer ? 'hold' : 'release');
  // PDF とノートを窓の中に並べる（左右とも、PDF の編集画面を iframe で開く）。状態が変わっても描き直さない
  if (route.startsWith('/split/')) {
    const [left, right] = route.slice('/split/'.length).split('/');
    lastRoute = route;
    viewer?.unmount();
    viewer = null;
    leaveQuiz();
    leaveQuizEdit();
    mountSplit(view, left, right);
    return;
  }
  unmountSplit();
  // PDF ビューアは状態が変わっても描き直さない（開いたまま。閉じるときだけ unmount）
  if (route.startsWith('/viewer/')) {
    // #/viewer/<資料>?page=<ページ>&find=<言葉>&from=search：さがす画面から、見つけたページを開いて言葉に印を付ける
    const [materialId, query = ''] = route.slice('/viewer/'.length).split('?');
    const jump = new URLSearchParams(query);
    lastRoute = route;
    const material = Object.values(state.data.materials)
      .flat()
      .find((m) => m.id === materialId);
    const course = state.data.courses.find((c) => c.id === material?.course_id);
    if (!viewerMod) {
      view.innerHTML = '<p class="muted" style="padding: var(--space-4)">PDF の画面を用意しています…</p>';
      loadViewer().then(render, (e) => toast('PDF の画面を読めませんでした', {error: true, detail: e.message}));
      return;
    }
    if (viewer?.materialId !== materialId) {
      viewer?.unmount();
      leaveQuiz();
      leaveQuizEdit();
      viewer = viewerMod.mountViewer(view, {
        materialId,
        course,
        page: Number(jump.get('page')) || 0,
        find: jump.get('find') ?? '',
        backLabel: jump.get('from') === 'search' ? 'さがす' : '',
        onBack:
          materialId === TRIAL_ID
            ? closeNoteTry // ノートの試し書き：開いてきた画面（ショップ・マイノート）へ戻る
            : EMBED
              ? () => window.parent.postMessage({type: 'split-close', id: materialId}, '*')
              : jump.get('from') === 'search'
                ? () => navigate('/search') // さがす画面から開いた：結果へ戻る
                : () => navigate(course ? `/course/${course.id}` : '/')
      });
    }
    // PDF のまわりの紙に貼るシール（窓に固定。PDF の下に置く）。着せ替えやシールの画像が変わったら貼り直す
    // 同じなら貼り直さない（上書き保存のたびに状態を読み直すので、画像を作り直して書いている手を止めないように。v0.16.30）
    const layer = stickerLayer(skinOf(state.data, course ?? null).stickers, 'viewer', state.data);
    const old = document.getElementById('viewer-stickers');
    if ((old?.dataset.src ?? '') === (layer ?? '')) return;
    old?.remove();
    if (layer) {
      view.insertAdjacentHTML(
        'afterbegin',
        layer.replace('<div class="sticker-layer', '<div id="viewer-stickers" class="sticker-layer')
      );
      document.getElementById('viewer-stickers').dataset.src = layer;
    }
    return;
  }
  // 編集画面を出たら読み直す（足したしおりなどを授業画面に出すため）
  if (viewer) setTimeout(() => reload().catch(console.error));
  viewer?.unmount();
  viewer = null;
  const same = route === lastRoute;
  // 並べ替えの最中も、同じ画面の描き直しは終わるまで待たせる（並べている途中の並びが消えないように）
  if (same && (composing || isReordering())) {
    deferred = true;
    return;
  }
  deferred = false;
  if (!same && lastRoute !== null) dismissNavigateToasts();
  const snap = same ? snapshot(view) : null;
  if (route === '/setup' && !same) resetSetup('first');
  if (route === '/settings/lms' && !same) resetSetup('lms', state.data);
  if (route === '/settings/lms-terms' && !same) resetSetup('terms', state.data);
  if (/^\/settings\/term(\?|$)/.test(route) && !same) resetTerm();
  if (!same && !route.startsWith('/quiz') && !route.startsWith('/review')) leaveQuiz();
  if (!same && !route.startsWith('/quiz-edit/')) leaveQuizEdit();
  if (!same && route !== '/search') leaveSearch();
  if (route === '/setup' || route === '/settings/lms' || route === '/settings/lms-terms')
    view.innerHTML = renderSetup(state);
  else if (route.startsWith('/course/')) {
    const course = state.data.courses.find((c) => c.id === route.slice('/course/'.length));
    view.innerHTML =
      course?.kind === 'folder' ? renderFolder(state, course) : renderCourse(state, route.slice('/course/'.length));
  } else if (route.startsWith('/folder-new')) view.innerHTML = renderFolderNew(state, route);
  // 学期の設定・時間割は社会人には出さない（古いリンクから来たときはホームへ。v0.44.0）
  else if (/^\/settings\/term(\?|$)/.test(route) && features(state.data.settings).school)
    view.innerHTML = renderTerm(state, route);
  else if (route.startsWith('/quiz-edit/')) view.innerHTML = renderQuizEdit(state, route.slice('/quiz-edit/'.length));
  else if (route === '/quizzes' || route.startsWith('/quizzes?')) view.innerHTML = renderQuizzes(state);
  else if (route.startsWith('/quiz') || route.startsWith('/review')) view.innerHTML = renderQuiz(state, route);
  else if (route === '/settings' || route.startsWith('/settings?')) view.innerHTML = renderSettings(state, route);
  else if (/^\/kisekae(\/edit)?(\?|$)/.test(route)) view.innerHTML = renderKisekae(state, route);
  else if (/^\/fudebako(\/|\?|$)/.test(route)) view.innerHTML = renderFudebako(state, route);
  else if (route === '/search') view.innerHTML = renderSearch();
  else if (route === '/timetable' && features(state.data.settings).school) view.innerHTML = renderTimetable(state);
  else view.innerHTML = renderHome(state);
  if (!same && lastRoute === '/' && route !== '/') swipeHint();
  lastRoute = route;
  if (snap) restore(view, snap);
  else {
    window.scrollTo(0, 0);
    // 画面が変わったら見出しにフォーカスを移す（読み上げで今いる画面が分かる）。授業画面は今日の回まで送る
    view.querySelector('h2')?.setAttribute('tabindex', '-1');
    view.querySelector('h2')?.focus({preventScroll: true});
    view.querySelector('[data-scroll-into-view]')?.scrollIntoView({block: 'center'});
  }
  if (route === '/search') mountSearch(view, {fresh: !same});
  view.dispatchEvent(new CustomEvent('rendered', {bubbles: true, detail: {route, fresh: !same}}));
}

// ホームの検索欄：Enter で、さがす画面へ（言葉を持っていく）
document.addEventListener('submit', (e) => {
  const form = e.target.closest?.('[data-search-form="home"]');
  if (!form) return;
  e.preventDefault();
  searchFor(form.querySelector('input').value);
  navigate('/search');
});
// ⌘K・Ctrl+K：どの画面からでも、さがす画面へ（PDF の編集画面では、その PDF の中を探す ⌘F がある）
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
  const route = location.hash.replace(/^#/, '') || '/';
  if (route.startsWith('/viewer/') || route.startsWith('/split/') || route.startsWith('/setup')) return;
  e.preventDefault();
  if (route === '/search') document.getElementById('search-q')?.focus();
  else navigate('/search');
});

/** 初めてホームから別の画面へ行ったとき 1 回だけ、2 本指のスワイプで戻れることを知らせる（手がかりが画面にないため） */
function swipeHint() {
  if (api.pad) return; // iPad にはトラックパッドがない
  const KEY = 'hint.swipe';
  try {
    if (window.localStorage.getItem(KEY)) return;
    window.localStorage.setItem(KEY, '1');
  } catch {
    return; // 記録できない環境では毎回出さず、何もしない
  }
  toast('前の画面へは、左上の「‹」のほか、トラックパッドを 2 本指で横になでても戻れます');
}

// role=tab の並び（シール帳のジャンル・机の道具の種類）：左右の矢印キーと Home・End で隣のタブへ移って選ぶ（WAI-ARIA の tab の決まり）。
// 選び直しで描き直す画面では、描き直したあとに選ばれているタブへフォーカスを戻す
document.addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  const tab = e.target?.closest?.('[role="tab"]');
  const list = tab?.closest('[role="tablist"]');
  if (!list) return;
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const i = tabs.indexOf(tab);
  const to =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? tabs.length - 1
        : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  e.preventDefault();
  const label = list.getAttribute('aria-label');
  tabs[to].focus();
  tabs[to].click();
  requestAnimationFrame(() => {
    if (document.activeElement?.getAttribute('role') === 'tab') return;
    const again = [...document.querySelectorAll('[role="tablist"]')].find(
      (l) => l.getAttribute('aria-label') === label
    );
    again?.querySelector('[role="tab"][aria-selected="true"]')?.focus({preventScroll: true});
  });
});

window.addEventListener('hashchange', render);
setTimeout(() => loadViewer().catch(() => {}), 1500); // 最初の画面を出したあと、PDF の画面を裏で読んでおく
// 勉強時間（shared/study.js。v0.44.2）：資料を開いている・クイズを解いているあいだ、窓が前にあって、
// 最後に触ってから IDLE_SEC 以内なら数える。並べた画面（split）では、それぞれの枠（EMBED）が自分の資料を数える
let lastInput = Date.now();
for (const t of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'])
  document.addEventListener(t, () => (lastInput = Date.now()), {capture: true, passive: true});
const studyMeter = createStudyMeter({
  active: () =>
    document.visibilityState === 'visible' && document.hasFocus() && Date.now() - lastInput < IDLE_SEC * 1000,
  target: () => {
    if (state.data?.settings?.studyTime === false) return null;
    const route = location.hash.replace(/^#/, '') || '/';
    if (route.startsWith('/viewer/')) return route.slice('/viewer/'.length).split('?')[0];
    // クイズを解いている（一覧・作る画面は数えない）：そのフォルダ・授業に。今日の復習はフォルダなし
    if (/^\/quiz(\?|$)/.test(route)) return `c:${new URLSearchParams(route.split('?')[1] ?? '').get('course') ?? ''}`;
    if (route.startsWith('/review')) return 'c:';
    return null;
  },
  // 送る先：資料の id、または「c:」とフォルダ・授業の id
  send: (key, seconds) =>
    void api['study.add']?.(
      key.startsWith('c:') ? {courseId: key.slice(2), seconds} : {materialId: key, seconds}
    ).catch?.(() => {})
});
setInterval(() => studyMeter.tick(), TICK_SEC * 1000);
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && studyMeter.flush());
window.addEventListener('pagehide', () => studyMeter.flush());
api.on('state.changed', () => reload().catch(console.error));
api.on('sync.progress', (p) => {
  state.progress = p;
  const el = document.getElementById('sync-status');
  if (el) el.textContent = progressText(p);
});
api.on('sync.finished', (r) => {
  state.progress = null;
  if (EMBED) return; // アプリ全体の知らせは親の画面だけで出す（並べた左右の画面で 3 つ重ならないように）
  if (r.status === 'login-required')
    return; // login.required の知らせで出す
  else if (r.status === 'failed' || r.status === 'browser-not-ready')
    toast(r.message || '同期に失敗しました', {error: true, detail: r.detail});
  else if (r.status === 'no-term') toast('学期の設定がありません（設定 → 授業と資料 → 学期）', {error: true});
  else if (r.status === 'terms-required') toast(r.message, {error: true});
  else if (r.status === 'plan-required') toast(r.message, {error: true});
  else
    toast(
      `同期しました：資料 ${r.materials ?? 0} 件保存${r.failures ? `・失敗 ${r.failures} 件（${r.message ?? ''}）` : ''}`,
      {detail: r.failures ? r.detail : ''}
    );
});
api.on('quiz.progress', () => reload().catch(console.error));
api.on('quiz.finished', (r) => {
  if (EMBED) return;
  if (r.ok) toast(`クイズができました（${r.count} 問${r.flagged ? `・要確認 ${r.flagged}` : ''}）`);
  else toast(r.message, {error: true, detail: r.detail});
});
document.addEventListener('keydown', (e) => !isTyping(e) && quizKey(e));
document.addEventListener('submit', (e) => {
  if (e.target.matches('[data-quiz-num]')) {
    e.preventDefault();
    quizSubmitNum(e.target);
  } else if (e.target.matches('[data-quiz-ask]')) {
    e.preventDefault();
    quizSubmitAsk(e.target);
  }
});
// LMS へのログインが要るとき：短い 1 行と「ログイン」（設定の 授業と資料 へ）。くわしい理由は「くわしく」に
api.on('login.required', ({label, message}) => {
  if (EMBED) return;
  const text = `${label ?? 'LMS'} へのログインが必要です`;
  toast(text, {
    error: true,
    action: {label: 'ログイン', run: () => navigate('/settings?tab=lms')},
    detail: message && message !== text ? message : ''
  });
});
// 2 段階認証などの画面（アプリの中でログインするレシピ login.inApp）：アプリの中でログインしている途中で、本人の入力が要る画面になった。
// その画面の見出し・説明・認証コードの欄・ボタンを、パレットノートのダイアログに写す（main の browser/challenge.js）
let challengeBox = null;
function showChallenge(c) {
  if (EMBED || !c?.id) return;
  if (c.done) {
    if (challengeBox?.dataset.id === c.id) challengeBox.close('done');
    return;
  }
  challengeBox?.close('replaced');
  const d = document.createElement('dialog');
  d.className = 'confirm-dialog login-challenge';
  d.dataset.id = c.id;
  d.setAttribute('aria-label', `${c.label || 'LMS'} の 2 段階認証`);
  d.innerHTML = `<form method="dialog">
    <h3>${esc(c.label || 'LMS')} の 2 段階認証</h3>
    ${c.title ? `<p><strong>${esc(c.title)}</strong></p>` : ''}
    ${c.text ? `<p class="muted login-challenge__text">${esc(c.text)}</p>` : ''}
    ${c.code ? '<label class="login-challenge__code">認証コード<input class="input" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="20" spellcheck="false"></label>' : ''}
    ${c.choices?.length ? `<div class="login-challenge__choices">${c.choices.map((l, i) => `<button type="button" class="btn btn--small" data-choice="${i}">${esc(l)}</button>`).join('')}</div>` : ''}
    <p class="muted login-challenge__hint">${c.code ? '認証アプリ・メール・SMS に届いたコードを入れて「送る」を押します。' : ''}スマホのアプリで承認する方法なら、承認してから「承認した」を押します。</p>
    <div class="confirm-dialog__foot"><button type="button" class="btn" data-cancel>キャンセル</button><button type="button" class="btn" data-wait>承認した</button>${c.code ? '<button type="submit" class="btn btn--primary" data-send>送る</button>' : ''}</div>
  </form>`;
  let answered = false;
  const reply = async (a) => {
    if (answered) return;
    answered = true;
    d.close('answered');
    const r = await api['login.answer']({id: c.id, ...a}).catch(() => null);
    if (!r?.ok && !a.cancel)
      toast('時間が過ぎたため、2 段階認証を受け付けませんでした。もう一度ログインしてください', {error: true});
  };
  const input = d.querySelector('input[name="code"]');
  d.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = input?.value.normalize('NFKC').replace(/\s+/g, '') ?? '';
    if (!/^[A-Za-z0-9-]{1,20}$/.test(code)) return toast('認証コードを入れてください', {error: true});
    reply({code});
  });
  d.querySelectorAll('[data-choice]').forEach((b) => (b.onclick = () => reply({choice: Number(b.dataset.choice)})));
  d.querySelector('[data-wait]').onclick = () => reply({wait: true});
  d.querySelector('[data-cancel]').onclick = () => reply({cancel: true});
  // Esc は「やめる」
  d.addEventListener('cancel', (e) => {
    e.preventDefault();
    reply({cancel: true});
  });
  d.addEventListener('close', () => {
    if (challengeBox === d) challengeBox = null;
    d.remove();
  });
  challengeBox = d;
  document.body.append(d);
  d.showModal();
  (input ?? d.querySelector('[data-choice], [data-wait]'))?.focus();
}
api.on('login.challenge', showChallenge);
// 窓を開き直したとき：答えを待っている 2 段階認証があれば出す
if (!EMBED)
  Promise.resolve(api['login.challenges']?.())
    .then((list) => (Array.isArray(list) ? list.at(-1) && showChallenge(list.at(-1)) : null))
    .catch(() => {});
api.on('route', (r) => navigate(r));
// メニューの拡大・縮小（⌘＋・⌘−・⌘0）。編集画面では PDF だけ、ほかの画面ではアプリ全体
api.on('zoom', (dir) => (split ? zoomSplit(dir) : viewer ? viewer.zoomStep(dir) : api.appZoom(dir)));

// ---- PDF とノートを窓の中に並べる（#/split/<左の資料>/<右の資料>。SPEC §8.6） ----
// 左右とも同じアプリの PDF の編集画面（index.html?pane=embed&side=left|right#/viewer/<id>）を iframe で開く。iframe ごとに自分の
// 大きさとスクロールを持つので、編集画面はそのまま使える。真ん中のつまみをドラッグで左右の幅を変える（このパソコンに覚える）。
// 道具は窓全体で 1 そろい（左右の画面の viewer/split.js）。ここ（親）は左右の知らせを回し、運んでいる影を窓全体に描き、
// 閉じる前に左右へ書きかけの保存を頼む。並べた表示は #view の外（body）に置く（ほかの画面を描いても消えないように）
let split = null; // {left, right, el, panes, active, ...}
const SPLIT_KEY = 'split.ratio';
const splitRatio = () => {
  try {
    const v = Number(localStorage.getItem(SPLIT_KEY));
    return v >= 0.25 && v <= 0.75 ? v : 0.5;
  } catch {
    return 0.5;
  }
};
const paneUrl = (id, side, other) =>
  `index.html?pane=embed&side=${side}&other=${encodeURIComponent(other)}#/viewer/${encodeURIComponent(id)}`;
const SIDES = ['left', 'right'];

function mountSplit(view, left, right) {
  if (split && split.left === left && split.right === right && !split.leaving) return;
  unmountSplit();
  view.innerHTML = '';
  const el = document.createElement('div');
  el.className = 'split';
  el.style.setProperty('--split', `${splitRatio() * 100}%`);
  el.innerHTML = `<iframe class="split__pane" title="左の資料" src="${esc(paneUrl(left, 'left', right))}"></iframe>
    <i class="split__mark split__mark--left is-active" aria-hidden="true"></i><i class="split__mark split__mark--right" aria-hidden="true"></i>
    <div class="split__bar" role="separator" aria-orientation="vertical" aria-label="左右の幅（ドラッグ・← → キーで変える）" aria-valuemin="25" aria-valuemax="75" tabindex="0"><span></span></div>
    <iframe class="split__pane" title="右の資料" src="${esc(paneUrl(right, 'right', left))}"></iframe>
    <div class="split__ghost" hidden></div>`;
  document.body.append(el);
  const bar = el.querySelector('.split__bar');
  const panes = [...el.querySelectorAll('iframe')];
  const ghost = el.querySelector('.split__ghost');
  const s = {left, right, el, panes, active: 0, titles: ['', ''], acks: null};
  split = s;
  const setRatio = (r, save = true) => {
    const v = Math.min(0.75, Math.max(0.25, r));
    el.style.setProperty('--split', `${v * 100}%`);
    bar.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    if (save)
      try {
        localStorage.setItem(SPLIT_KEY, String(v));
      } catch {
        // 覚えられなくても変えられる
      }
  };
  setRatio(splitRatio(), false);
  bar.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    el.classList.add('is-dragging'); // ドラッグの間は iframe にマウスを取られないように
    const move = (ev) => setRatio((ev.clientX - el.getBoundingClientRect().left) / el.clientWidth);
    const up = () => {
      el.classList.remove('is-dragging');
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      bar.removeEventListener('pointercancel', up);
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
  });
  bar.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setRatio(splitRatio() + (e.key === 'ArrowLeft' ? -0.05 : 0.05));
  });
  const send = (i, msg) => panes[i]?.contentWindow?.postMessage(msg, '*');
  // 左右の画面からの知らせ
  s.onMessage = (e) => {
    const i = panes.findIndex((f) => f.contentWindow === e.source);
    if (i < 0) return;
    const d = e.data ?? {};
    const other = 1 - i;
    if (d.type === 'split-active') {
      // 最後に触った側：メニューの拡大・縮小、押して貼るシール・素材、ポーチの赤シート・定規の向け先
      s.active = i;
      for (const k of [0, 1]) send(k, {type: 'split-active-is', side: SIDES[i]});
      // 最後に触った側の上に色の線（押して貼るシール・赤シートなどはこちらに出る）
      for (const [k, m] of el.querySelectorAll('.split__mark').entries()) m.classList.toggle('is-active', k === i);
    } else if (d.type === 'split-relay') {
      // もう片方にしてもらう。運んで離した点は、窓の中の位置に直してから渡す
      const msg = {...d, type: 'split-do'};
      if (d.what === 'drop') {
        const from = panes[i].getBoundingClientRect();
        const to = panes[other].getBoundingClientRect();
        const dx = from.left - to.left;
        const dy = from.top - to.top;
        Object.assign(msg, {px: d.px + dx, py: d.py + dy, cx: d.cx + dx, cy: d.cy + dy});
      }
      send(other, msg);
    } else if (d.type === 'split-ghost') {
      // 運んでいる影：窓全体の上に描く（分かれ目をまたいでも見える）
      if (d.phase === 'lift') {
        ghost.innerHTML = String(d.html ?? '');
        ghost.hidden = false;
      } else if (d.phase === 'move') {
        const r = panes[i].getBoundingClientRect();
        Object.assign(ghost.style, {
          left: `${r.left + d.x}px`,
          top: `${r.top + d.y}px`,
          width: `${d.w}px`,
          height: `${d.h}px`
        });
      } else {
        ghost.hidden = true;
        ghost.innerHTML = '';
      }
    } else if (d.type === 'split-title') {
      s.titles[i] = String(d.title ?? '');
      document.title = `${s.titles.filter(Boolean).join(' ＋ ') || 'PDF とノート'} — パレットノート`;
    } else if (d.type === 'split-left') s.acks?.(i);
    else if (d.type === 'split-swap' && d.id) {
      // ノートの「資料」から：もう片方（PDF）を同じ回の別の PDF に替える。左右の書きかけを保存してから並べ直す
      const otherNow = i === 0 ? s.right : s.left;
      const ids = i === 0 ? [s.left, String(d.id)] : [String(d.id), s.right];
      if (String(d.id) !== otherNow) flushSplit(s).then(() => navigate(`/split/${ids[0]}/${ids[1]}`));
    } else if (d.type === 'split-close') {
      // 「閉じる」：左右の書きかけを保存してから、もう片方を窓いっぱいに出す
      const id = i === 0 ? s.right : s.left;
      flushSplit(s).then(() => navigate(id ? `/viewer/${id}` : '/'));
    }
  };
  window.addEventListener('message', s.onMessage);
  document.title = 'PDF とノート — パレットノート';
}

/** 左右の画面に、書きかけ（打っている文字・保存待ち）を保存してもらう。両方の返事か 5 秒で終わる */
function flushSplit(s) {
  if (s.flushed) return s.flushed;
  s.flushed = new Promise((resolve) => {
    const waiting = new Set([0, 1]);
    const done = () => {
      clearTimeout(timer);
      s.acks = null;
      resolve();
    };
    const timer = setTimeout(done, 5000);
    s.acks = (i) => {
      waiting.delete(i);
      if (!waiting.size) done();
    };
    for (const f of s.panes) f.contentWindow?.postMessage({type: 'split-leave'}, '*');
  });
  return s.flushed;
}

/** 並べるのをやめる：すぐ見えなくし、左右の保存が済んでから取り除く（取り除くと iframe の中は保存されずに消えるため） */
function unmountSplit() {
  if (!split) return;
  const s = split;
  split = null;
  s.leaving = true;
  s.el.style.visibility = 'hidden';
  s.el.style.pointerEvents = 'none';
  document.title = 'パレットノート';
  flushSplit(s).then(() => {
    window.removeEventListener('message', s.onMessage);
    s.el.remove();
  });
}
/** メニューの拡大・縮小は、最後に触った側の PDF だけ */
function zoomSplit(dir) {
  split.panes[split.active]?.contentWindow?.postMessage({type: 'split-zoom', dir}, '*');
}
// 並べた画面の中：親からの拡大・縮小を受ける（最後に触った側は viewer/split.js が知らせる）
if (EMBED)
  window.addEventListener('message', (e) => {
    if (e.source === window.parent && e.data?.type === 'split-zoom') viewer?.zoomStep(e.data.dir);
  });

// 画面内のボタンは data-action で受ける（1 か所で委譲）
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const {action} = el.dataset;
  try {
    if (action.startsWith('quiz-') && (await quizAction(action, el))) return;
    if (action.startsWith('qe-') && (await quizEditAction(action, el))) return;
    if (action === 'open-course') navigate(`/course/${el.dataset.id}`);
    else if (action === 'exam-edit') {
      const course = state.data?.courses.find((c) => c.id === el.dataset.id);
      if (course) openExamDialog(course);
    } else if (action === 'rename') renameFrom(el);
    else if (action === 'nav') navigate(el.dataset.route);
    else if (action === 'sync') {
      const r = await api['sync.run']({
        courseId: el.dataset.courseId || undefined,
        full: el.dataset.full === '1' || undefined
      });
      if (r?.error) toast(r.error, {error: true});
      else if (el.dataset.full === '1') toast('過去の回も含めて全部確かめます（数分かかります）'); // ふだんの同期は「同期中 n/m」で分かる
    } else if (action === 'open-pdf') navigate(`/viewer/${el.dataset.id}`);
    else if (action === 'round-notebook') {
      // 紙を選んで作る（前に選んだ紙に ✓。選んだ紙は次の初期値になる）
      const r = el.getBoundingClientRect();
      // いちばん下は「アナログノート」：Palette スキャンノートを撮って取り込む（scan-dialog.js。docs/SPEC-SCAN.md）
      openMenu('ノートの紙', [...paperChoices(), ['scan', '　 アナログノート…']], r.left, r.bottom + 4, async (key) => {
        if (key === 'scan')
          return openScan({courseId: el.dataset.courseId, roundId: el.dataset.roundId, sub: el.dataset.sub || ''});
        setNotePaper(key);
        // 名前を付けて、新しく作る（1 つの付箋に何冊でも。v0.32.0）
        const name = await askNoteName(el.dataset.courseId, el.dataset.roundId, el.dataset.sub || '');
        if (name == null) return;
        el.disabled = true;
        await openNotebook(el.dataset.courseId, el.dataset.roundId, {
          paper: notePaperList().find((p) => p.key === key),
          sub: el.dataset.sub || '',
          fresh: true,
          name
        });
        el.disabled = false;
      });
    } else if (action === 'open-office') {
      await openOffice(el.dataset.id, el);
    } else if (action === 'open-material') {
      const r = await api['material.open']({materialId: el.dataset.id});
      if (r?.error) toast(r.error, {error: true});
      else reload();
    } else if (action === 'refetch-material') {
      await refetchMaterial(el.dataset.id, el.dataset.name);
    } else if (action === 'reveal-material') {
      const r = await api['material.reveal']({materialId: el.dataset.id});
      if (r?.error) toast(r.error, {error: true});
    } else if (action === 'login') {
      // 要確認の「ログイン窓を開く」。自動ログインがオンなら ID とパスワードは窓に入れてある。ログインできたらそのまま同期する
      el.disabled = true;
      const r = await api['connection.login']({connectionId: el.dataset.id, mode: 'visible'});
      toast(r?.ok ? 'ログインしました。同期を始めます' : r?.message || r?.error || 'ログインできませんでした', {
        error: !r?.ok
      });
      if (r?.ok) await api['sync.run']({connectionId: el.dataset.id});
      reload();
    } else if (action === 'round-add') {
      // 付箋を足して、すぐ名前を入れられるようにする（空のままなら題のない付箋。薄く「タイトルを入力」）
      const r = await api['round.add']({courseId: el.dataset.courseId});
      if (r?.error) return toast(r.error, {error: true});
      await reload();
      const btn = document.querySelector(
        `[data-drop="${CSS.escape(r.round.id)}"] :is(.rename-btn, .round-note__placeholder)`
      );
      if (btn) {
        btn.closest('.round-note')?.scrollIntoView({block: 'center'});
        renameFrom(btn);
      }
    } else if (action === 'round-remove') {
      // 自分で足した付箋を消す（中の資料・ノートは「振り分け前」へ移す）
      if (
        !(await confirmDialog(
          `付箋「${el.dataset.name}」を消しますか？${el.dataset.files === '0' ? '' : '\n中の資料とノートは「振り分け前」へ移します。'}`,
          {ok: '消す', danger: true}
        ))
      )
        return;
      const r = await api['round.remove']({roundId: el.dataset.roundId});
      if (r?.error) return toast(r.error, {error: true});
      toast(r.moved ? `付箋を消しました（${r.moved} 件を「振り分け前」へ移しました）` : '付箋を消しました');
      await reload();
    } else if (action === 'sub-add') {
      // 自分のフォルダに付箋（下のフォルダ）を足して、すぐ名前を変えられるようにする
      const r = await api['folder.addSub']({courseId: el.dataset.courseId});
      if (r?.error) return toast(r.error, {error: true});
      await reload();
      const btn = document.querySelector(`.round-note--folder[data-sub="${CSS.escape(r.sub)}"] .rename-btn`);
      if (btn) {
        btn.closest('.round-note')?.scrollIntoView({block: 'center'});
        renameFrom(btn);
      }
    } else if (action === 'sub-remove') {
      // iPad（api.pad）にはゴミ箱がないので消す。名前のない付箋（最初の付箋）は名前を出さない
      const where = api.pad ? 'この iPad から消します（元に戻せません）' : 'パソコンのゴミ箱へ移します';
      const named = el.dataset.name && el.dataset.name !== 'この付箋' ? `付箋「${el.dataset.name}」` : 'この付箋';
      const what = el.dataset.sub
        ? `中のファイルも、フォルダ「${el.dataset.sub}」ごと${where}。`
        : `この付箋のファイル（フォルダの直下のファイル）を${where}。ほかの付箋はそのままです。`;
      if (!(await confirmDialog(`${named}を消しますか？\n${what}`, {ok: '消す', danger: true}))) return;
      const r = await api['folder.removeSub']({courseId: el.dataset.courseId, sub: el.dataset.sub});
      if (r?.error) return toast(r.error, {error: true});
      toast(api.pad ? '付箋を消しました' : '付箋を消しました（パソコンのゴミ箱にあります）');
      await reload();
    } else if (action === 'upload') {
      // 付箋の「＋ ファイル」は、その回（自分のフォルダは、その下のフォルダ）へ入れる
      const r = await api['material.upload']({
        courseId: el.dataset.courseId,
        roundId: el.dataset.roundId || null,
        sub: el.dataset.sub || ''
      });
      if (r?.error) toast(r.error, {error: true});
      else if (!r.canceled) uploaded(r);
    } else if (action === 'finish-setup') {
      // 初回のセットアップを終える（次から起動時に出さない。LMS はあとからでも 設定 → 授業と資料 からつなげる）
      await api['settings.update']({patch: {skipSetup: true}});
      await reload();
      navigate(el.dataset.next || '/');
    } else if (action === 'material-menu') {
      const r = el.getBoundingClientRect();
      openMaterialMenu(el.dataset.id, r.left, r.bottom + 4);
    } else if (action === 'course-menu') {
      const r = el.getBoundingClientRect();
      openCourseMenu(el.dataset.id, r.left, r.bottom + 4);
    } else if (action === 'card-menu') {
      // カードの右上の「⋯」：右クリックと同じメニューを、ボタンの下に出す
      const card = el.closest('.folder-slot')?.querySelector('.folder[data-action="open-course"]');
      const r = el.getBoundingClientRect();
      if (card) openCardMenu(card, r.left, r.bottom + 4);
    } else if (action === 'folder-add') {
      // 自分のフォルダを足す：作るか、パソコンのフォルダを登録するか。
      // iPad（api.pad）にはパソコンのフォルダがないので、選ばずに作る画面へ（v0.45.1。前は iPad でも「登録」が出た）
      if (api.pad) return navigate('/folder-new?mode=new');
      const r = el.getBoundingClientRect();
      openMenu(
        'フォルダを追加',
        [
          ['new', '新しくフォルダを作る'],
          ['link', 'パソコンのフォルダを登録']
        ],
        r.left + 12,
        r.top + 40,
        (mode) => navigate(`/folder-new?mode=${mode}`)
      );
    } else if (action === 'folder-create') {
      const name = document.getElementById('fn-name')?.value ?? '';
      const scope = document.querySelector('input[name=fn-scope]:checked')?.value ?? 'term';
      el.disabled = true;
      const each = document.querySelector('input[name=fn-each]:checked')?.value === 'each';
      const r = await api['folder.create']({name, scope, mode: el.dataset.mode, each}).finally(
        () => (el.disabled = false)
      );
      if (r?.error) return toast(r.error, {error: true});
      if (r.canceled) return;
      if (r.each) {
        // 中のフォルダを 1 つずつ登録した：ホームへ戻って、登録した数を知らせる
        toast(eachText(r), {error: !r.added.length});
        await reload();
        return navigate('/');
      }
      if (r.truncated) toast('ファイルが多いため、一部だけを表示しています（2000 件まで）', {error: true});
      // 授業のとき：担当教員・教室（SPEC §8.9）
      const teacher = document.getElementById('fn-teacher')?.value.trim() ?? '';
      const room = document.getElementById('fn-room')?.value.trim() ?? '';
      if (r.courseId && (teacher || room)) {
        const u = await api['course.update']({courseId: r.courseId, patch: {teacher, room}});
        if (u?.error) toast(u.error, {error: true});
      }
      await reload();
      navigate(`/course/${r.courseId}`);
    } else if (action === 'folder-scan') {
      const r = await api['folder.scan']({courseId: el.dataset.courseId});
      if (r?.error) toast(r.error, {error: true});
      else toast(folderScanText(r) || '変わったファイルはありませんでした', {error: r.missing});
      reload();
    } else if (action === 'folder-reveal') {
      const r = await api['folder.reveal']({courseId: el.dataset.courseId});
      if (r?.error) toast(r.error, {error: true});
    } else if (action === 'folder-scope') {
      const r = await api['folder.update']({courseId: el.dataset.courseId, scope: el.dataset.scope});
      if (r?.error) toast(r.error, {error: true});
      else
        (toast(
          el.dataset.scope === 'always'
            ? 'マイフォルダにしました（学期が変わっても残ります）'
            : '今学期のフォルダにしました'
        ),
          reload());
    } else if (action === 'remove-material') {
      // パレットノートから消す（パソコンのファイルは残す）。先に確かめ、消したあとの知らせからも戻せる（v0.42.4。ノートは戻せない）
      if (
        !(await confirmDialog(
          `「${el.dataset.name ?? 'このファイル'}」をパレットノートから消しますか？\nパソコンのファイルはそのまま残ります。LMS の同期でも、もう取り込みません`,
          {ok: '消す', danger: true}
        ))
      )
        return;
      const materialId = el.dataset.id;
      const r = await api['material.remove']({materialId});
      if (r?.error) return toast(r.error, {error: true});
      toast(
        r?.was ? '消しました' : '消しました（パソコンのファイルはそのまま残っています）',
        r?.was
          ? {
              action: {
                label: '元に戻す',
                run: async () => {
                  const b = await api['material.restore']({materialId, was: r.was});
                  if (b?.error) return toast(b.error, {error: true});
                  toast('戻しました');
                  reload();
                }
              }
            }
          : {}
      );
      reload();
    } else if (action === 'quiz-pick') {
      for (const x of document.querySelectorAll('input[name=quiz-make]'))
        x.checked = el.dataset.pick === 'new' ? !x.dataset.hasQuiz : false;
    } else if (action === 'quiz-make-picked') {
      const picked = [...document.querySelectorAll('input[name=quiz-make]:checked')];
      if (!picked.length) return toast('回を選んでください', {error: true});
      const redo = picked.filter((x) => x.dataset.hasQuiz).map((x) => x.dataset.label);
      if (
        redo.length &&
        !(await confirmDialog(`${redo.join('・')}のクイズを作り直しますか？（これまでの記録は残ります）`, {
          ok: '作り直す'
        }))
      )
        return;
      const roundIds = picked.map((x) => x.value);
      const r = await api['quiz.generate']({roundIds});
      if (r?.error) return toast(r.error, {error: true});
      for (const x of picked) x.checked = false;
      toast(roundIds.length > 1 ? `${r.queued} 回分を順に作ります（1 回 1〜2 分）` : '作っています（1〜2 分）');
      reload();
    } else if (action === 'calendar-dismiss') {
      // ホームの「学年暦を入れる」案内を、この学期では出さない
      await api['settings.update']({patch: {calendarDismiss: el.dataset.termId}});
      reload();
    } else if (action === 'quiz-range') {
      const picked = [...document.querySelectorAll('input[name=quiz-range]:checked')].map((x) => x.value);
      if (!picked.length) return toast('回を 1 つ以上選んでください', {error: true});
      navigate(`/quiz?course=${el.dataset.courseId}&quizzes=${picked.join(',')}&mode=exam&r=${Date.now()}`);
    } else if (action === 'quiz-generate') {
      const roundIds = el.dataset.rounds.split(',').filter(Boolean);
      const r = await api['quiz.generate']({roundIds});
      if (r?.error) toast(r.error, {error: true});
      else toast(roundIds.length > 1 ? `${r.queued} 回分を順に作ります（1 回 1〜2 分）` : '作っています（1〜2 分）');
      reload();
    } else if (action === 'quiz-cloze') {
      // 文字隠しマーカーからの穴埋め（§11.3）。AI を使わないのですぐできる。同じ回のクイズがあれば置き換える（前の版の記録は残る）
      if (
        el.dataset.hasQuiz &&
        !(await confirmDialog('この回のクイズを、隠した語の穴埋めで作り直しますか？（これまでの記録は残ります）', {
          ok: '作り直す'
        }))
      )
        return;
      el.disabled = true;
      const r = await api['quiz.fromMasks']({roundId: el.dataset.round}).finally(() => (el.disabled = false));
      if (r?.error) return toast(r.error, {error: true});
      toast(`穴埋めを ${r.count} 問作りました`);
      reload();
    } else if (action === 'open-external') await api['shell.openExternal']({url: el.dataset.url});
    else if (action === 'open-data-dir') await api['app.openDataDir']();
    else if (action === 'open-logs') await api['app.openLogs']();
    else if (action === 'notices') {
      const r = await api['app.notices']();
      if (r?.error) toast(r.error, {error: true});
      else textDialog('第三者のソフトウェアのライセンス', r.text);
    } else if (action === 'policy')
      textDialog('利用規約とプライバシーポリシー', policyText({appStore: appStoreEdition(), lite: !!state.data?.lite}));
    else if (action === 'open-root') await api['shell.openRoot']();
    else if (action === 'pick-dir') {
      const r = await api['settings.pickDownloadDir']();
      if (r?.error) toast(r.error, {error: true});
      else if (r.dir) reload();
    } else if (action === 'reset-dir') {
      await api['settings.update']({patch: {resetRoot: true}});
      reload();
    } else if (action === 'install-browser') {
      toast('ブラウザを準備しています…（数分かかります）');
      const r = await api['browser.install']();
      toast(r?.ok ? 'ブラウザの用意ができました' : r?.message || 'ブラウザの準備に失敗しました', {error: !r?.ok});
      reload();
    }
  } catch (err) {
    toast(err.message, {error: true});
  }
});

// ---- ホームの授業・フォルダのカード：右クリック（トラックパッドの 2 本指タップ・タッチの長押し）で「開く」「削除」など ----
// ---- 名前を変える：名前の上に入力欄を重ねる。Enter・外を押すと決める、Esc でやめる ----
function renameAt(target, value, save) {
  document.querySelector('.rename-pop')?.remove();
  const r = target.getBoundingClientRect();
  const cs = window.getComputedStyle(target);
  const input = document.createElement('input');
  input.className = 'rename-pop input';
  input.value = value;
  input.maxLength = 80;
  Object.assign(input.style, {
    left: `${Math.max(8, r.left - 6)}px`,
    top: `${r.top + r.height / 2}px`,
    width: `${Math.min(window.innerWidth - 16, Math.max(r.width + 40, 200))}px`,
    font: cs.font
  });
  document.body.append(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (ok) => {
    if (done) return;
    done = true;
    input.remove();
    if (!ok || input.value.trim() === value.trim()) return;
    try {
      const res = await save(input.value.trim());
      if (res?.error) return toast(res.error, {error: true});
      await reload();
    } catch (err) {
      toast(err.message, {error: true});
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}
/** 名前を変える：自分のフォルダ・LMS を使わない授業・回の付箋・自分のフォルダの中のフォルダ */
function renameCourse(course, target) {
  if (!canRename(course)) return;
  if (course.kind === 'folder')
    return renameAt(target, course.name, (name) => api['folder.update']({courseId: course.id, name}));
  return renameAt(target, course.name, (name) => api['course.update']({courseId: course.id, patch: {name}}));
}
// 名前をダブルクリックしても変えられる（そばに ✎ のある名前だけ）
document.addEventListener('dblclick', (e) => {
  const target = e.target.closest?.('[data-rename-target]');
  const btn = target?.closest('[data-rename-box]')?.querySelector('[data-action="rename"]');
  if (!btn) return;
  e.preventDefault();
  window.getSelection()?.removeAllRanges(); // ダブルクリックで選ばれた文字を外す
  renameFrom(btn);
});
function renameFrom(el) {
  const target = el.closest('[data-rename-box]')?.querySelector('[data-rename-target]') ?? el;
  const {what, id, sub, value} = el.dataset;
  if (what === 'course' || what === 'folder') {
    const course = state.data.courses.find((c) => c.id === id);
    if (course) renameCourse(course, target);
  } else if (what === 'round') renameAt(target, value, (title) => api['round.update']({roundId: id, title}));
  else if (what === 'sub') renameAt(target, value, (name) => api['folder.renameSub']({courseId: id, sub, name}));
  else if (what === 'conn') renameAt(target, value, (label) => api['connection.update']({connectionId: id, label}));
}

let cardMenu = null;
let menuOpenedAt = 0;
let menuOpener = null; // メニューを開いたときにいた所（閉じたら戻る）
const closeCardMenu = () => {
  if (!cardMenu) return;
  // メニューの中にいたまま閉じたら、開いた所へ戻る（戻さないと、キーボードでは画面の先頭からたどり直しになる）
  const back = cardMenu.contains(document.activeElement) ? menuOpener : null;
  cardMenu.remove();
  cardMenu = null;
  menuOpener = null;
  if (back?.isConnected) back.focus();
};
/** 小さなメニューを x・y に出す。items は [鍵, 名前]。選ぶと onPick(鍵) */
function openMenu(label, items, x, y, onPick) {
  closeCardMenu();
  closeSkinPicker();
  menuOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  cardMenu = document.createElement('div');
  menuOpenedAt = Date.now();
  cardMenu.className = 'card-menu';
  cardMenu.setAttribute('role', 'menu');
  cardMenu.setAttribute('aria-label', label);
  // 3 つ目があれば色見本（付箋の「色を変える」）
  cardMenu.innerHTML = items
    .map(
      ([k, l, swatch]) =>
        `<button type="button" role="menuitem" data-card-menu="${k}">${swatch ? `<span class="card-menu__swatch" style="--swatch: ${esc(swatch)}" aria-hidden="true"></span>` : ''}${esc(l)}</button>`
    )
    .join('');
  document.body.append(cardMenu);
  const {width, height} = cardMenu.getBoundingClientRect();
  cardMenu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
  cardMenu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
  cardMenu.querySelector('button').focus();
  // メニューの決まった動き：↑↓ で動く・Home と End で端へ・Esc で閉じる
  cardMenu.onkeydown = (ev) => {
    const list = [...cardMenu.querySelectorAll('button')];
    const i = list.indexOf(document.activeElement);
    const to = {ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: list.length - 1}[ev.key];
    if (to !== undefined) {
      ev.preventDefault();
      list[(to + list.length) % list.length].focus();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeCardMenu();
    }
  };
  cardMenu.onclick = (ev) => {
    const what = ev.target.closest('[data-card-menu]')?.dataset.cardMenu;
    if (!what) return;
    closeCardMenu();
    onPick(what);
  };
}
/**
 * 授業フォルダ・自分のフォルダを削除する（v0.27.9。それまでの「ホームから外す」＝非表示の代わり）：確かめてから、
 * パレットノートの記録（資料の一覧・メモ・クイズ）を消してホームに出さない。パソコンのフォルダとファイルはそのまま残す。
 * LMS の授業は、次の同期でも作り直さない
 */
async function deleteCourse(course) {
  const folder = course.kind === 'folder';
  const where = folder ? `パソコンのフォルダ（${course.dirName ?? course.name}）` : 'パソコンの授業フォルダ';
  // iPad にはパソコンのフォルダがないので、残るものの案内は出さない（v0.32.9。前は iPad でも「パソコンの…」と出た）
  const keeps = api.pad ? '' : `${where}とファイルはそのまま残ります。`;
  if (
    !(await confirmDialog(
      `「${course.name}」を消しますか？\nパレットノートからは消え、ホームにも出なくなります（メモ・クイズの記録も消えます）。${keeps}${folder ? '' : 'LMS の同期でも、もう取り込みません'}`,
      {ok: '消す', danger: true}
    ))
  )
    return false;
  const r = await api['course.remove']({courseId: course.id});
  if (r?.error) {
    toast(r.error, {error: true});
    return false;
  }
  toast(
    api.pad
      ? `「${course.name}」を消しました`
      : `「${course.name}」を消しました（パソコンのファイルはそのまま残っています）`
  );
  await reload();
  return true;
}

/**
 * 並べ替えを始める（右クリック →「並べ替え」・付箋の長押し）：container の中の [data-sort-key] が揺れ、ドラッグで入れ替える。
 * 右上の ✓ で並びを覚える（範囲は container の data-sort-scope）。Esc でやめると元の並びに戻す
 */
function beginSort(container, grab = null) {
  const scope = container?.dataset.sortScope;
  if (!scope) return;
  closeCardMenu();
  const ok = startReorder(container, {
    itemSelector: '[data-sort-key]',
    grab,
    hint: grab ? 'そのまま動かして並べ替えます。終わったら右上の ✓ を押します' : undefined,
    onDone: async (keys, changed) => {
      if (changed) {
        const r = await api['settings.update']({patch: {order: {scope, keys}}});
        if (r?.error) toast(r.error, {error: true});
      }
      await reload();
    },
    onCancel: () => render()
  });
  if (!ok) toast('並べ替えるものが 2 つ以上ありません');
}
const sortable = (el) => {
  const box = el?.closest('[data-sort-scope]');
  return box && box.querySelectorAll(':scope > [data-sort-key]').length > 1 ? box : null;
};

// 付箋の色（--pop1〜5）。右クリック →「色を変える」で選ぶ
const STICKY_COLORS = [
  [1, '黄色'],
  [2, 'ピンク'],
  [3, '緑'],
  [4, '水色'],
  [5, 'オレンジ']
];
/** 付箋のメニュー（右クリック）：色を変える・並べ替え・消す（消せる付箋だけ） */
function openStickyMenu(note, x, y) {
  const courseId = note.dataset.courseId;
  const key = note.dataset.sortKey;
  const course = state.data?.courses.find((c) => c.id === courseId);
  if (!course || key == null) return;
  const del = note.querySelector('[data-action="round-remove"], [data-action="sub-remove"]');
  const box = sortable(note);
  const items = [
    ['color', '色を変える…'],
    ...(box ? [['sort', '並べ替え']] : []),
    ...(del ? [['delete', '付箋を消す…']] : [])
  ];
  const label = note.getAttribute('aria-label') ?? '付箋';
  openMenu(label, items, x, y, (what) => {
    if (what === 'sort') return beginSort(box);
    if (what === 'delete') return del.click();
    const now = state.data.settings.stickyColors?.[courseId]?.[key] ?? null;
    openMenu(
      '付箋の色',
      [
        ...STICKY_COLORS.map(([n, name]) => [String(n), `${now === n ? '✓ ' : ''}${name}`, `var(--pop${n})`]),
        ['0', `${now ? '' : '✓ '}もとの色`]
      ],
      x,
      y,
      async (pick) => {
        const color = pick === '0' ? null : Number(pick);
        const r = await api['settings.update']({patch: {stickyColor: {courseId, key, color}}});
        if (r?.error) return toast(r.error, {error: true});
        await reload();
      }
    );
  });
}

/** フォルダのメニュー（右クリック・カードの「⋯」）：開く・名前を変える・着せ替え・並べ替え・削除 */
function openCardMenu(card, x, y) {
  const course = state.data?.courses.find((c) => c.id === card.dataset.id);
  if (!course) return;
  const items = [
    ['open', '開く'],
    ...(canRename(course) ? [['rename', '名前を変える…']] : []),
    ['skin', '着せ替え…'],
    ...(sortable(card) ? [['sort', '並べ替え']] : []),
    ['delete', '消す…']
  ];
  openMenu(course.name, items, x, y, (what) => {
    if (what === 'open') navigate(`/course/${course.id}`);
    else if (what === 'sort') beginSort(sortable(card));
    else if (what === 'rename') renameCourse(course, card.querySelector('.folder__name') ?? card);
    else if (what === 'skin') {
      const r = card.getBoundingClientRect();
      openSkinPicker(course, card, r.right + 8, r.top);
    } else if (what === 'delete') deleteCourse(course).catch((err) => toast(err.message, {error: true}));
  });
}
/** メニューの項目から、画面のボタンと同じ操作を動かす（data-action の処理をそのまま使う） */
function fire(action, data = {}) {
  const b = document.createElement('button');
  b.hidden = true;
  b.dataset.action = action;
  Object.assign(b.dataset, data);
  document.body.append(b);
  b.click();
  b.remove();
}
const materialOf = (id) => {
  for (const [courseId, list] of Object.entries(state.data?.materials ?? {})) {
    const m = list.find((x) => x.id === id && !x.copyOf);
    if (m) return {m, course: state.data.courses.find((c) => c.id === courseId)};
  }
  return {};
};
/** ノートの名前を変える（v0.32.1。ファイルの名前も変わる） */
async function renameNote(id, current) {
  const now = String(current ?? '').replace(/\.pdf$/i, '');
  const name = await promptDialog('ノートの名前', {value: now, ok: '変える', maxlength: 80});
  if (name == null || !name.trim() || name.trim() === now) return;
  const r = await api['note.rename']({materialId: id, name});
  if (r?.error) return toast(r.error, {error: true});
  await reload();
}
/** 見つからなくなった LMS の資料を取り直す：その授業の全部の回を確かめ直し、見つかれば同じ場所に戻す */
async function refetchMaterial(id, name) {
  const r = await api['material.refetch']({materialId: id});
  if (r?.error) return toast(r.error, {error: true});
  toast(`「${name}」を LMS から取り直します（この授業の全部の回を確かめます）`);
}
/**
 * Word・PowerPoint・Excel を開く（v0.46.0）：PDF にして（一度作ったものはそのまま）編集画面で開く。
 * 変えるのに数秒かかるので、押したものを止めて知らせを出す。できなければ理由を出し、「⋯」→ ほかのアプリで開く を案内する
 */
let officeBusy = false;
async function openOffice(id, el = null) {
  if (officeBusy) return;
  officeBusy = true;
  if (el) el.disabled = true;
  const wait = setTimeout(() => toast('PDF にしています…（書き込めるようにします）', {untilNavigate: true}), 400);
  try {
    const r = await api['material.toPdf']({materialId: id});
    if (r?.error) return toast(`${r.error}（「⋯」→「ほかのアプリで開く」で、元のファイルを開けます）`, {error: true});
    if (r.made) toast('PDF にしました。元のファイルもそのまま残っています');
    await reload();
    navigate(`/viewer/${r.materialId}`);
  } finally {
    clearTimeout(wait);
    officeBusy = false;
    if (el?.isConnected) el.disabled = false;
  }
}
/** 資料のメニュー（右クリック・資料の「⋯」）：開く・フォルダで表示・別の付箋へ移す・削除（パソコンのファイルは残す） */
function openMaterialMenu(id, x, y) {
  const {m, course} = materialOf(id);
  if (!m || !course) return;
  const pdf = /\.pdf$/i.test(m.name) && m.source !== 'export';
  const here = m.round_id ?? 'own';
  // 並べて開く（同じ窓の中で PDF を左、ノートを右に）：ノートには同じ回の PDF を、回の PDF には同じ回のノート（なければ作る）を
  const sameRound = (x) => (x.round_id ?? null) === (m.round_id ?? null) && x.status === 'ok' && !x.copyOf;
  const roundList = state.data?.materials?.[course.id] ?? [];
  const splitPdfs =
    m.source === 'note'
      ? roundList.filter((x) => sameRound(x) && /\.pdf$/i.test(x.name) && !['note', 'export'].includes(x.source))
      : [];
  // 回の PDF：同じ回のノート（何冊でも。v0.32.0）。ノートでない資料・回のない資料は undefined（メニューに出さない）
  const office = !!officeKind(m.name) && m.status === 'ok';
  const splitNotes = pdf && m.source !== 'note' && m.round_id ? roundNotes(course.id, m.round_id) : undefined;
  // 自分のフォルダの資料は、パソコンのフォルダの中の場所がそのまま並びなので、付箋のあいだでは移さない
  const moves =
    course.kind === 'folder'
      ? []
      : placesOf(state.data, course)
          .filter((p) => p.value !== here)
          .map((p) => [`move:${p.value}`, `${p.label}へ移す`]);
  // 見つからなくなった LMS の資料：LMS から取り直せる（自分で入れたファイルは取り直せない）
  const canRefetch =
    !api.pad && m.status === 'missing' && !!m.url && course.kind !== 'folder' && !!course.connection_id;
  const items = [
    ...(canRefetch ? [['refetch', 'LMS から取り直す']] : []),
    // Word・PowerPoint・Excel：「開く」は PDF にして編集画面で（v0.46.0）。元のファイルは「ほかのアプリで開く」で Office などへ
    ...(office
      ? [
          ['open', 'PDF にして開く（書き込める）'],
          ['open-app', 'ほかのアプリで開く']
        ]
      : [['open', '開く']]),
    ...(api.pad ? [] : [['reveal', 'フォルダで表示']]), // iPad にはパソコンのフォルダがない
    // ファイルそのものを外へ渡す（main/share.js）：コピーして LINE・メール・Finder に貼る、Mac の共有メニュー（メール・AirDrop など）
    // Mac App Store の版はコピーを出さない（コピーに使う osascript を App Sandbox の中から動かせない）。共有とドラッグは使える
    ...(api.pad || api.mas || m.status !== 'ok' || m.copyOf
      ? []
      : [['copy-file', 'ファイルをコピー（LINE・メールに貼る）']]),
    ...(api.pad || m.status !== 'ok' || m.copyOf || !IS_MAC
      ? []
      : [['share-file', '共有…（メール・メッセージ・AirDrop）']]),
    ...(moves.length ? [['move', '別の付箋へ移す…']] : []),
    // 授業の PDF（LMS から取ったもの）・自分で入れたファイル・自分のフォルダのファイル。写し（copyOf）は元の資料のメニューから
    ...(m.source !== 'note' && m.source !== 'export' && !m.copyOf ? [['trash', '消す…']] : []),
    ...(splitPdfs.length ? [['split-pdf', 'PDF と並べて開く…']] : []),
    ...(splitNotes ? [['split-note', splitNotes.length > 1 ? 'ノートと並べて開く…' : 'ノートと並べて開く']] : []),
    ...(m.source === 'note'
      ? [
          ['rename-note', '名前を変える…'],
          ['trash-note', 'ノートを消す…']
        ]
      : [])
  ];
  openMenu(m.name, items, x, y, (what) => {
    if (what === 'open') fire(pdf ? 'open-pdf' : office ? 'open-office' : 'open-material', {id});
    else if (what === 'open-app') fire('open-material', {id});
    else if (what === 'refetch') refetchMaterial(id, m.name);
    else if (what === 'reveal') fire('reveal-material', {id});
    else if (what === 'copy-file')
      api['material.copyFile']({materialId: id}).then((r) =>
        r?.error
          ? toast(r.error, {error: true})
          : toast(`「${m.name}」をコピーしました。LINE のトークやメールに貼り付けると、ファイルとして送れます`)
      );
    else if (what === 'share-file')
      api['material.share']({materialId: id}).then((r) => r?.error && toast(r.error, {error: true}));
    else if (what === 'trash') fire('remove-material', {id, name: m.name});
    else if (what === 'trash-note') removeNote(id, m.name).catch((err) => toast(err.message, {error: true}));
    else if (what === 'rename-note') renameNote(id, m.name).catch((err) => toast(err.message, {error: true}));
    else if (what === 'split-pdf') {
      if (splitPdfs.length === 1) return openSplit(splitPdfs[0].id, id);
      openMenu(
        '並べて開く PDF',
        splitPdfs.map((x) => [x.id, x.name]),
        x,
        y,
        (pid) => openSplit(pid, id)
      );
    } else if (what === 'split-note') {
      // まだノートがなければ、紙を選び、名前を付けて作ってから並べる
      const create = () => {
        openMenu('ノートの紙', paperChoices(), x, y, async (key) => {
          setNotePaper(key);
          const name = await askNoteName(course.id, m.round_id);
          if (name == null) return;
          openNotebookSide(course.id, m.round_id, {
            paper: notePaperList().find((p) => p.key === key),
            from: id,
            fresh: true,
            name
          });
        });
      };
      if (splitNotes.length === 1) return openSplit(id, splitNotes[0].id);
      if (!splitNotes.length) return create();
      openMenu(
        '並べて開くノート',
        [...splitNotes.map((n) => [n.id, n.name.replace(/\.pdf$/i, '')]), ['new', '新しいノート…']],
        x,
        y,
        (nid) => (nid === 'new' ? create() : openSplit(id, nid))
      );
    }
    // 移す先は回の数だけあるので、選んでから 2 つ目のメニューで出す（ドラッグでも移せる）
    else if (what === 'move')
      openMenu(`${m.name} を移す先`, moves, x, y, (to) =>
        moveMaterial(id, to.slice(5)).catch((err) => toast(err.message, {error: true}))
      );
  });
}
/** 授業・自分のフォルダの「⋯」：めったに使わない操作 */
function openCourseMenu(id, x, y) {
  const course = state.data?.courses.find((c) => c.id === id);
  if (!course) return;
  const items = [];
  // iPad（api.pad）：パソコンのフォルダを開く・同期・AI の設定はパソコンでだけできるので出さない。フォルダは開くたびに読み直す
  const pc = !api.pad;
  if (course.kind === 'folder') {
    if (pc) items.push(['reveal', 'フォルダを開く（パソコンのフォルダ）']);
    if (pc) items.push(['scan', '読み直す（パソコンで足した・消したファイルを反映）']);
    if (features(state.data.settings).terms)
      items.push(
        course.scope === 'always' ? ['scope:term', '今学期のフォルダにする'] : ['scope:always', 'マイフォルダにする']
      );
    items.push(['exam', course.exam_date ? '試験日を直す…' : '試験日を決める…']);
    items.push(['delete', 'フォルダを消す…']);
  } else {
    const conn = state.data.connections.find((c) => c.id === course.connection_id);
    if (pc && conn && conn.kind !== 'manual') {
      items.push(['sync', 'この授業を同期']);
      items.push(['full', '過去の回も全部確かめる（数分かかります）']);
    }
    if (course.lms_url) items.push(['lms', `${conn?.label || 'LMS'} で開く`]);
    const quizzes = state.data.quizzes?.[id] ?? [];
    if (pc && !state.data.quiz?.key?.set && !quizzes.length) items.push(['quiz', 'クイズを作る…（AI を設定）']);
    items.push(['exam', course.exam_date ? '試験日を直す…' : '試験日を決める…']);
    items.push(['delete', '授業を消す…']);
  }
  openMenu(course.name, items, x, y, (what) => {
    if (what === 'scan') fire('folder-scan', {courseId: id});
    else if (what === 'reveal') fire('folder-reveal', {courseId: id});
    else if (what === 'sync') fire('sync', {courseId: id});
    else if (what.startsWith('scope:')) fire('folder-scope', {courseId: id, scope: what.slice(6)});
    else if (what === 'full') fire('sync', {courseId: id, full: '1'});
    else if (what === 'lms') fire('open-external', {url: course.lms_url});
    else if (what === 'quiz') navigate('/settings?focus=quiz');
    else if (what === 'exam') openExamDialog(course);
    else if (what === 'delete')
      deleteCourse(course)
        .then((done) => done && navigate('/'))
        .catch((err) => toast(err.message, {error: true}));
  });
}
document.addEventListener('contextmenu', (e) => {
  // 資料の紙の右クリック：資料のメニュー
  const file = e.target.closest?.('.file[data-material]:not([data-copy])');
  if (file) {
    e.preventDefault();
    const r = file.getBoundingClientRect();
    const at = e.clientX || e.clientY;
    return openMaterialMenu(file.dataset.material, at ? e.clientX : r.left + 16, at ? e.clientY : r.top + 16);
  }
  // 付箋の右クリック：付箋のメニュー（色を変える・並べ替え・消す）
  const note = e.target.closest?.('.round-note[data-sort-key]');
  if (note) {
    e.preventDefault();
    const r = note.getBoundingClientRect();
    const at = e.clientX || e.clientY;
    return openStickyMenu(note, at ? e.clientX : r.left + 16, at ? e.clientY : r.top + 16);
  }
  const card = e.target.closest?.('.folder[data-action="open-course"]');
  closeCardMenu();
  closeSkinPicker();
  if (!card) return;
  e.preventDefault();
  // キーボードのメニューキー（Shift+F10）では座標が (0,0) なので、フォルダの位置に出す
  const r = card.getBoundingClientRect();
  const at = e.clientX || e.clientY;
  openCardMenu(card, at ? e.clientX : r.left + 16, at ? e.clientY : r.top + 16);
});
document.addEventListener('pointerdown', (e) => cardMenu && !cardMenu.contains(e.target) && closeCardMenu());

// ---- 付箋の長押し：そのまま並べ替えを始め、押している付箋を持ち上げる（授業の回の付箋・フォルダの付箋）----
// 持ち上げたまま動かすと並べ替え（✓ で覚える）、動かさずに離すと付箋のメニュー（色を変える・並べ替え・消す）。
// ボタン・ファイル（ドラッグでほかの付箋へ移す）・入力欄の上では始めない。押してすぐ動かしたら（画面を流した）やめる
const HOLD_MS = 450;
const HOLD_SLOP = 8;
let hold = null;
const endHold = () => {
  clearTimeout(hold?.timer);
  hold = null;
};
document.addEventListener('pointerdown', (e) => {
  endHold();
  if (isReordering() || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const note = e.target.closest?.('.round-note[data-sort-key]');
  if (
    !note ||
    e.target.closest('button, a, input, textarea, select, [contenteditable="true"], .file, [draggable="true"]')
  )
    return;
  const box = sortable(note);
  if (!box || note.parentElement !== box) return;
  const h = {id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY};
  h.timer = setTimeout(() => {
    hold = null;
    if (!note.isConnected || isReordering()) return;
    window.getSelection()?.removeAllRanges(); // 長押しで選ばれた文字を外す
    navigator.vibrate?.(10);
    // 動かさずに離したら、これまでの長押し（右クリック）と同じく付箋のメニューを出す
    beginSort(box, {el: note, pointerId: h.id, x: h.x, y: h.y, onStill: () => openStickyMenu(note, h.x, h.y)});
  }, HOLD_MS);
  hold = h;
});
document.addEventListener('pointermove', (e) => {
  if (!hold || e.pointerId !== hold.id) return;
  hold.x = e.clientX;
  hold.y = e.clientY;
  if (Math.hypot(e.clientX - hold.x0, e.clientY - hold.y0) > HOLD_SLOP) endHold();
});
for (const ev of ['pointerup', 'pointercancel', 'dragstart']) document.addEventListener(ev, endHold, true);
window.addEventListener('scroll', endHold, {passive: true});
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeCardMenu());
// スクロールしたら閉じる。ただし開いた直後は閉じない（トラックパッドの慣性で動いている最中に押すと、出たとたんに消えていた）
window.addEventListener('scroll', () => cardMenu && Date.now() - menuOpenedAt > 250 && closeCardMenu(), {
  passive: true
});
window.addEventListener('hashchange', closeCardMenu);

// ---- 授業画面：ファイルを入れる・付箋のあいだで移す ----
function folderScanText(r) {
  if (r.missing) return 'フォルダが見つかりません（移動・名前の変更・外付けのディスクを外したとき）';
  const parts = [];
  if (r.added) parts.push(`${r.added} 件のファイルが増えました`);
  if (r.removed) parts.push(`${r.removed} 件のファイルがなくなりました`);
  if (r.rebased)
    parts.push(
      `ほかのアプリで変えた PDF が ${r.rebased} 件ありました。その変更を残すため、前の書き込みは PDF に描き込まれた形で残し、アプリでは動かせなくなります`
    );
  if (r.truncated) parts.push('ファイルが多いため、一部だけを表示しています（2000 件まで）');
  return parts.join('。');
}
// 自分のフォルダを開いたら読み直す（パソコンの側で足した・消したファイルを反映する）。変わったときだけ描き直す
document.getElementById('view').addEventListener('rendered', async (e) => {
  const {route, fresh} = e.detail;
  if (!fresh || !route.startsWith('/course/')) return;
  const course = state.data.courses.find((c) => c.id === route.slice('/course/'.length));
  if (course?.kind !== 'folder') return;
  const r = await api['folder.scan']({courseId: course.id});
  if (r?.error) return toast(r.error, {error: true});
  if (r.missing || r.truncated || r.rebased) toast(folderScanText(r), {error: r.missing || r.truncated});
  if (r.added || r.removed || r.rebased) reload();
});
function uploaded(r) {
  const parts = [];
  if (r.added) parts.push(`${r.added} 件を入れました`);
  if (r.dup?.length)
    parts.push(
      `${r.dup.map((d) => `${d.name}（${d.where}にあります）`).join('、')}は同じものがあるので入れませんでした`
    );
  if (r.failed?.length) parts.push(`${r.failed.map((d) => d.name).join('、')}は入れられませんでした`);
  toast(parts.join('。') || '入れるファイルがありませんでした', {
    error: !r.added && !!(r.dup?.length || r.failed?.length)
  });
  reload();
}
async function moveMaterial(materialId, place) {
  const r = await api['material.move']({materialId, roundId: place === 'own' ? null : place});
  if (r?.error) toast(r.error, {error: true});
  reload();
}
// 問題の編集：欄を変えたら下書きに覚える（「変更を保存」でまとめて保存。v0.17.5）
document.addEventListener('input', (e) => {
  if (e.target.closest?.('[data-qe]')) quizEditInput(e.target);
});
// 授業資料の自動取り込みの振り分け待ち（ホーム。v0.17.0）：授業を選び直したら回の選択肢を入れ替え、「入れる」「取り込まない」
document.addEventListener('change', (e) => {
  const sel = e.target.closest?.('[data-import-course]');
  if (!sel) return;
  const li = sel.closest('[data-import-id]');
  const round = li.querySelector('[data-import-round]');
  const course = state.data.courses.find((c) => c.id === sel.value);
  const newName = li.querySelector('[data-import-newname]');
  if (newName) newName.hidden = sel.value !== 'new';
  round.innerHTML = importRoundOptions(state.data, sel.value);
  round.hidden = !course || course.kind === 'folder';
});
document.addEventListener('click', async (e) => {
  const btn = e.target.closest?.('[data-import-accept], [data-import-dismiss]');
  if (!btn) return;
  const li = btn.closest('[data-import-id]');
  const id = li.dataset.importId;
  btn.disabled = true;
  try {
    if (btn.matches('[data-import-dismiss]')) {
      const r = await api['import.dismiss']({id});
      if (r?.error) toast(r.error, {error: true});
    } else {
      const courseId = li.querySelector('[data-import-course]').value;
      if (!courseId) return toast('入れる授業を選んでください', {error: true});
      const roundId = li.querySelector('[data-import-round]').value || null;
      const remember = !!li.querySelector('[data-import-remember]')?.checked;
      // Teams のチーム：新しい授業（自分のフォルダ）を作って入れる
      const newCourse = courseId === 'new' ? (li.querySelector('[data-import-newname]')?.value.trim() ?? '') : '';
      if (courseId === 'new' && !newCourse) return toast('新しい授業の名前を入れてください', {error: true});
      const r = await api['import.accept']({
        id,
        courseId: courseId === 'new' ? null : courseId,
        roundId: courseId === 'new' ? null : roundId,
        remember,
        newCourse
      });
      if (r?.error) toast(r.error, {error: true});
      else
        toast(
          `${r.result === 'dup' ? `もう入っている資料でした（${r.label}）` : `${r.label} に入れました`}${r.team ? '。次からこのチームの資料は自動で入れます' : r.remembered ? `。${r.remembered} を覚えました` : ''}`
        );
    }
  } finally {
    btn.disabled = false;
    reload();
  }
});
api.on('import.pending', (p) => {
  if (EMBED) return;
  toast(p.label ? `${p.name} を ${p.label} に入れますか` : `${p.name} を取り込みますか`, {
    action: {label: '振り分ける', run: () => navigate('/')}
  });
});
api.on('import.done', (p) => {
  if (EMBED) return;
  toast(p.dup ? `${p.name} はもう入っていました` : `${p.name} を ${p.label} に入れました`);
});
document.addEventListener('change', (e) => {
  const sel = e.target.closest?.('[data-move-material]');
  if (sel && sel.value)
    moveMaterial(sel.dataset.moveMaterial, sel.value).catch((err) => toast(err.message, {error: true}));
});
const MATERIAL_TYPE = 'application/x-daigaku-material';
const IS_MAC = /Mac/i.test(navigator.platform);
// パソコンでは、資料のカードのドラッグを OS のファイルのドラッグにする（main/share.js）。Finder・エクスプローラー・LINE のトーク・
// メールへそのまま落とせる。アプリの中の付箋へ落としたときは、つかんだ資料（outDrag）を移す（外から来たファイルとは名前で見分ける）
let outDrag = null;
document.addEventListener('dragstart', (e) => {
  const card = e.target.closest?.('[data-drag-material]');
  if (!card) return;
  const id = card.dataset.dragMaterial;
  if (!api.pad && api.dragOut) {
    e.preventDefault();
    outDrag = {id, name: materialOf(id).m?.name ?? '', at: Date.now()};
    api.dragOut(id);
    return;
  }
  e.dataTransfer.setData(MATERIAL_TYPE, id);
  e.dataTransfer.effectAllowed = 'move';
});
/**
 * ファイルを落とす先：付箋（data-drop）・ホームのフォルダのカード・フォルダや授業の画面の空いた所（最初の付箋へ）
 * @returns {{el: Element, place: string, courseId: string, sub: string} | null}
 */
function dropTarget(target) {
  const note = target.closest?.('[data-drop]');
  if (note) return {el: note, place: note.dataset.drop, courseId: note.dataset.courseId, sub: note.dataset.sub || ''};
  const card = target.closest?.('.folder[data-action="open-course"][data-id]');
  if (card) return {el: card, place: 'own', courseId: card.dataset.id, sub: ''};
  if (/^#\/course\//.test(location.hash) && target.closest?.('#view')) {
    const first = document.querySelector('#view [data-drop="own"]');
    if (first) return {el: first, place: 'own', courseId: first.dataset.courseId, sub: first.dataset.sub || ''};
  }
  return null;
}
// 付箋の外に落としたファイルで画面が開き直さないよう、ドロップは画面全体で止める（Electron は既定でファイルを開いてしまう）
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  const note = dropTarget(e.target)?.el ?? null;
  document.querySelectorAll('.round-note--drop').forEach((n) => n !== note && n.classList.remove('round-note--drop'));
  if (note) {
    note.classList.add('round-note--drop');
    e.dataTransfer.dropEffect = e.dataTransfer.types.includes(MATERIAL_TYPE) ? 'move' : 'copy';
  } else e.dataTransfer.dropEffect = 'none';
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget)
    document.querySelectorAll('.round-note--drop').forEach((n) => n.classList.remove('round-note--drop'));
});
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.querySelectorAll('.round-note--drop').forEach((n) => n.classList.remove('round-note--drop'));
  const drop = dropTarget(e.target);
  if (!drop) return;
  const place = drop.place;
  try {
    let materialId = e.dataTransfer.getData(MATERIAL_TYPE);
    // アプリの資料をつかんで（OS のドラッグで）アプリの中へ落とした：取り込まずに移す（同じ授業の中だけ。自分のフォルダは移さない）
    const got = [...e.dataTransfer.files];
    if (
      !materialId &&
      outDrag &&
      Date.now() - outDrag.at < 10 * 60_000 &&
      got.length === 1 &&
      got[0].name === outDrag.name
    )
      materialId = outDrag.id;
    outDrag = null;
    if (materialId) {
      const {m, course} = materialOf(materialId);
      if (!m || course?.kind === 'folder' || m.course_id !== drop.courseId) return; // 同じ場所・移せない所：何もしない
      return await moveMaterial(materialId, place);
    }
    // フォルダは入れない（ファイルだけ）
    const list = [...e.dataTransfer.items]
      .filter((it) => it.kind === 'file' && it.webkitGetAsEntry?.()?.isFile !== false)
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (!list.length) return toast('フォルダは入れられません。ファイルをドラッグしてください', {error: true});
    toast(`${list.length} 件を入れています…`);
    const files = await Promise.all(
      list.map(async (f) => ({name: f.name, data: new Uint8Array(await f.arrayBuffer())}))
    );
    const r = await api['material.uploadData']({
      courseId: drop.courseId,
      roundId: place === 'own' ? null : place,
      sub: drop.sub, // 自分のフォルダの付箋（下のフォルダ）へ落としたら、その下のフォルダへ
      files
    });
    if (r?.error) toast(r.error, {error: true});
    else uploaded(r);
  } catch (err) {
    toast(err.message, {error: true});
  }
});

reload().catch((e) => {
  document.getElementById('view').innerHTML =
    `<div class="card"><h2>起動できませんでした</h2><p>${esc(e.message)}</p></div>`;
});

// 画面側で捕まえ損ねた例外・Promise の失敗：黙って止まらず、知らせてログに残す（main の process.on と対）
window.addEventListener('error', (e) => {
  // ResizeObserver の「ループ」は、描き直しを次の枠へ回したという知らせで、害がない（仕様どおり）。知らせに出さない
  if (/^ResizeObserver loop/.test(e.message ?? '')) return;
  console.error(e.error ?? e.message);
  toast('画面で問題が起きました', {error: true, detail: String(e.error?.stack ?? e.message ?? e)});
});
window.addEventListener('unhandledrejection', (e) => {
  console.error(e.reason);
  toast('処理に失敗しました', {error: true, detail: String(e.reason?.stack ?? e.reason?.message ?? e.reason)});
});
