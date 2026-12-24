// 持ち物のページ（SPEC §15）。上の切り替えボタンの「持ち物」。ページの中は「筆箱」「ポーチ」の 2 つ。右上の「ショップ」からショップへ。
// 「ポーチ」：ポーチの道具（赤シート・電卓・メモ帳・定規・タイマー）。
// 「わたしの筆箱」：筆箱に入れる 6 本（編集画面の PDF の横に出る）とペンケースを選ぶ。持っている文房具の一覧。
// 「ショップ」：上に「新しく入りました」の帯、検索と絞り込み、シリーズ（同じ品の色ちがい）ごとの札。色は札の右下の丸で選ぶ。
//   ポイントの品（公式の品）は白い札にグレーの枠、円の品は値段帯（shared/stationery.js の TIERS）で札の紙を変える。
//   押すと詳細ページ（#/fudebako/item/<id>）へ。3D モデルの品は、拡大・回転して細部を見られる（renderer/model3d.js）。
//   道具の詳細ページには、試し書きの付箋（views/tryout.js。文字隠しペン・赤シートで消える色のペンは赤シートも）を置く。
// 買う：ポイントの品も円の品も「カートへ入れる」→ カート（#/fudebako/cart）→ レジ（#/fudebako/checkout）→ 注文完了（#/fudebako/order/<id>）。
//   ポイントの品の分はレジで残高から引く（足りなければ買えない）。右上のポイントの札から、残高・もらい方・履歴（#/fudebako/points）。
// 筆箱がいっぱいのときは、詳細ページ・注文完了で「何本目と入れ替えるか」を選んで入れる（swapButtons）。
//   α 版の円の決済はデモ（実際の請求はない。カードの番号は下 4 桁だけ注文の記録に残す）。ポイントの品だけならカードの入力はない。
// 持ち物・筆箱の中身はメインの設定（stationery）に保存する（ipc.js の stationery.purchase・stationery.arrange）
import {esc, toast} from '../ui-kit.js';
import {navigate, refresh, state} from '../store.js';
import {cart} from '../cart.js';
import {strokePath} from '../../shared/ink.js';
import {tryout} from './tryout.js';
import {NOTES, cardArt, formatSpec, noteEditor, notesPage} from './notebook-shelf.js';
import {FORMATS, coverArt, cropOf, gapFixed, pageSvg} from '../../shared/notebooks.js';
import {openNoteTry} from './notebook-try.js';
import {POUCH_ART} from '../desk-tools.js';
import {DAILY, EARN, WEEK_DAYS, dayOf, pt, weekOf} from '../../shared/points.js';
import {appStoreEdition} from '../../shared/profile.js';
import {
  PAYMENT_METHODS,
  SLOTS,
  TOOL_KINDS,
  TYPES,
  TYPE_LABEL,
  kindOf,
  typeLabel,
  cartPoints,
  cartTotal,
  CASE_INFO,
  GEAR,
  PEN_SIZES,
  POUCH_INFO,
  caseArt,
  PAID_ON_SALE,
  isGear,
  isPaid,
  itemOf,
  feelLabel,
  priceLabel,
  shopSeries as allSeries,
  siblingsOf,
  stationeryState,
  tierOf,
  toolArt,
  yen
} from '../../shared/stationery.js';

const api = window.daigaku;
const ui = {
  slot: 0, // わたしの筆箱：入れ替える場所（何本目か）
  // ショップ：棚（points：ポイントで交換・paid：購入する品）・検索・絞り込み・並び替え・シリーズごとに選んだ色
  shop: {shelf: 'points', q: '', type: 'all', unowned: false, sort: 'rec', pick: {}}
};
const SORTS = {rec: 'おすすめ順', cheap: '安い順', dear: '高い順', name: '名前順'};

const st = () => stationeryState(state.data?.stationery);

/** ゆるい波（見本の線。筆圧が少しずつ変わる） */
const wave = (x0, n) =>
  Array.from({length: n}, (_, i) => [x0 + i * 2.8, 12 + Math.sin(i / 5) * 5, 0.35 + 0.3 * Math.sin(i / 9)]);

/** 書いた線の見本（ボールペン・マーカーの色と太さ。多機能ペンは芯ごとに短い線） */
function sample(item) {
  if (item.refills) {
    const w = 120 / item.refills.length;
    const paths = item.refills
      .map(
        (r, k) =>
          `<path fill="${r.color}" d="${strokePath(wave(4 + k * w, Math.floor((w - 6) / 2.8)), r.width * 1.6)}"/>`
      )
      .join('');
    return `<svg class="fb-sample" viewBox="0 0 120 24" aria-hidden="true">${paths}</svg>`;
  }
  if (item.type === 'pen') {
    // ゆるい波を、筆圧が少しずつ変わる線で書く（見本なので太さは 2 倍に見せる）。筆圧なしのペンは同じ太さのまま
    return `<svg class="fb-sample" viewBox="0 0 120 24" aria-hidden="true"><path fill="${item.color}" d="${strokePath(wave(6, 40), item.width * 1.6, {pressure: item.even ? 'even' : true})}"/></svg>`;
  }
  if (item.type === 'marker')
    return `<svg class="fb-sample" viewBox="0 0 120 24" aria-hidden="true"><text x="8" y="14" font-size="12" fill="#333">パレットノート</text><rect x="6" y="${item.thick ? 10 : 13}" width="72" height="${item.thick ? 7 : 3.5}" rx="2" fill="${item.color}" style="mix-blend-mode:multiply"/></svg>`;
  if (item.type === 'lasso')
    return `<svg class="fb-sample" viewBox="0 0 120 24" aria-hidden="true"><text x="12" y="16" font-size="12" fill="#333">パレットノート</text><ellipse cx="54" cy="12" rx="50" ry="10.5" fill="none" stroke="${item.color}" stroke-width="1" stroke-dasharray="3 2.5"/></svg>`;
  if (item.type === 'ai')
    return `<svg class="fb-sample" viewBox="0 0 120 24" aria-hidden="true"><text x="8" y="14" font-size="12" fill="#333">パレットノート</text><path d="M6 19 Q40 16 78 19" fill="none" stroke="${item.color}" stroke-width="1.6" stroke-linecap="round"/><text x="88" y="16" font-size="10" fill="${item.color}">AI</text></svg>`;
  if (item.type === 'hider')
    return `<svg class="fb-sample" viewBox="0 0 120 24" aria-hidden="true"><text x="8" y="16" font-size="12" fill="#333">パレットノート</text><rect x="6" y="5" width="64" height="14" rx="2" fill="${item.color}" style="mix-blend-mode:multiply"/></svg>`;
  return '';
}

/** 品の説明（色・太さ） */
function spec(item) {
  if (item.refills)
    return `${esc(item.maker)}・${item.refills.length - (item.refills.some((r) => r.sharp) ? 1 : 0)}&${item.refills.filter((r) => r.sharp).length}（${item.refills.map((r) => esc(r.name)).join('・')}）・替え芯は ${esc(item.refill)} 規格`;
  if (item.atelier) return [item.maker, item.note].filter(Boolean).map(esc).join('・');
  if (item.type === 'case') return CASE_INFO[item.style]?.short ?? '';
  if (item.type === 'pouch') return POUCH_INFO[item.style]?.short ?? '';
  if (item.type === 'calc' || item.type === 'timer') return esc(item.note ?? '');
  if (item.pencil) return `芯 ${item.lead}`;
  if (item.type === 'pen') return feelLabel(item) ? `書き味：${feelLabel(item)}` : '';
  if (item.type === 'marker') return item.thick ? '太め' : 'ふつう';
  if (item.type === 'hider') return '赤シートで隠れる色';
  if (item.type === 'lasso') return '囲んで選ぶ・動かす';
  if (item.type === 'ai') return '囲む・線を引くと AI に聞ける';
  return '';
}

/** 札の絵。3D モデルの品は、ドラッグで回せる 3D 表示（renderer/model3d.js が中を作る）。big は詳細ページ（拡大もできる）。foot: false で下のボタンを省く */
const art = (item, {big = false, foot = true} = {}) =>
  item.type === 'notebook'
    ? coverArt(item, {width: big ? 200 : 120})
    : isGear(item) && !big
      ? caseArt(item, {flat: true})
      : item.art === 'model' || (big && item.model3d) // パステルの品（2D の絵）も、詳細ページでは 3D で回して見られる
        ? `<div class="model-view${big ? ' model-view--big' : ''}" data-model="${esc(item.art === 'model' ? item.model : item.model3d)}" data-item="${esc(item.id)}"${big ? ' data-model-zoom="1"' : ''} role="img" aria-label="${esc(item.name)}の 3D モデル"></div>
        ${
          foot
            ? `<div class="${big ? 'fb-detail__foot' : 'model-view__foot'}">${
                big
                  ? '<button type="button" class="btn btn--small btn--quiet" data-model-reset>向きを戻す</button>'
                  : `<button type="button" class="btn btn--small btn--quiet" data-action="nav" data-route="/fudebako/item/${esc(item.id)}">くわしく</button>`
              }</div>`
            : ''
        }`
        : isGear(item)
          ? caseArt(item, {flat: true})
          : toolArt(item);
/** 札・一覧の小さな絵（ノートは表紙、ペンケースなどは平らな絵、道具は軸の絵） */
const thumb = (it) =>
  it.type === 'notebook'
    ? coverArt(it, {width: 64})
    : isGear(it)
      ? caseArt(it, {flat: true})
      : toolArt(it, {flat: true});
const detailRoute = (item) => `/fudebako/item/${encodeURIComponent(item.id)}`;
const SHOP = '/fudebako?tab=shop';

const POUCH = '/fudebako?tab=pouch';

/** 持ち物の切り替え（筆箱・ポーチ・ノート）。画面の切り替え（アドレスが変わる）なので、いまいる画面を aria-current で示す */
function tabs(now) {
  const tab = (id, route, label) =>
    `<button type="button" class="fb-tab" aria-current="${now === id ? 'page' : 'false'}" data-action="nav" data-route="${route}">${label}</button>`;
  return `<nav class="fb-tabs" aria-label="持ち物">${tab('case', '/fudebako', '筆箱')}${tab('pouch', POUCH, 'ポーチ')}${tab('notes', NOTES, 'ノート')}</nav>`;
}
/** 右上のショップへのボタン（持ち物のページ。前はカートのボタンがあった場所） */
function shopButton() {
  return `<button type="button" class="shop-cart" data-action="nav" data-route="${SHOP}">${ICON.bag} ショップ</button>`;
}
/** いまのポイントの残高 */
const balance = () => state.data?.points?.balance ?? 0;
/** 右上のポイントの札（押すと、残高・もらい方・履歴のページ） */
function pointsButton() {
  return `<button type="button" class="shop-points" data-action="nav" data-route="/fudebako/points" aria-label="ポイント（${pt(balance())}）">${ICON.coin}<b>${balance().toLocaleString('ja-JP')}</b> pt</button>`;
}
/** 右上のカートのボタン（入っている数つき） */
function cartButton() {
  const n = cart.count();
  return `<button type="button" class="shop-cart" data-action="nav" data-route="/fudebako/cart" aria-label="カート（${n} 点）">${ICON.cart} カート${n ? `<b class="shop-cart__n">${n}</b>` : ''}</button>`;
}
const ICON = {
  search:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.8-3.8"/></svg>',
  coin: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="#f5c542" stroke="#b8860b" stroke-width="1.6"/><text x="12" y="16.2" text-anchor="middle" font-size="11" font-weight="700" fill="#7a5600" font-family="sans-serif">P</text></svg>',
  cart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2l2.4 11h11l2-7H7"/><circle cx="9.5" cy="19" r="1.3"/><circle cx="17" cy="19" r="1.3"/></svg>',
  bag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8h14l-1 12H6L5 8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>'
};

// ポーチの道具（desk-tools.js の四隅のポーチと同じもの）。PDF の編集画面の右下から出す
const POUCH_TOOLS = [
  ['sheet', '赤シート'],
  ['calc', '電卓'],
  ['memo', 'メモ帳'],
  ['ruler', '定規'],
  ['timer', 'タイマー']
];
/** ポーチ：選んでいるポーチと中の道具。ポーチ・電卓・タイマーは持っている中から選ぶ（ショップで別の形を買える） */
function pouchPage(s) {
  const owned = s.owned.map(itemOf).filter(Boolean);
  // 種類ごとの札：持っている品を並べ、押すとそれを使う
  const choose = (type) => {
    const items = owned.filter((it) => it.type === type);
    return `<section class="fb-group"><h3>${TYPE_LABEL[type]}</h3><div class="fb-grid fb-grid--cases">${items
      .map(
        (
          it
        ) => `<button type="button" class="fb-card fb-card--case${s[GEAR[type]] === it.id ? ' is-in' : ''}" data-fb="gear" data-id="${esc(it.id)}" aria-pressed="${s[GEAR[type]] === it.id}">
          <div class="fb-card__art">${caseArt(it, {flat: true})}</div><div class="fb-card__name">${esc(it.name)}</div>
          ${s[GEAR[type]] === it.id ? '<span class="muted fb-card__state">使っています</span>' : ''}</button>`
      )
      .join('')}</div></section>`;
  };
  const bag = itemOf(s.pouchId);
  // いつも入っている道具（形は 1 つ）
  const fixed = POUCH_TOOLS.filter(([k]) => k !== 'calc' && k !== 'timer');
  return `
    <div class="fb-pouch-top">
      <div class="fb-pouch-top__bag">${bag ? art(bag, {foot: false}) : ''}</div>
      <div><h3>${esc(bag?.name ?? 'ポーチ')}</h3>
        <div class="fb-grid fb-pouch">${fixed
          .map(
            ([k, name]) =>
              `<div class="fb-card"><div class="fb-card__art">${POUCH_ART[k]}</div><div class="fb-card__name">${name}</div></div>`
          )
          .join('')}</div>
      </div>
    </div>
    ${choose('pouch')}${choose('calc')}${choose('timer')}`;
}

/** わたしの筆箱：ペンケースの中に 6 本。押した場所に、下の一覧から入れる */
function mine(s) {
  const kase = itemOf(s.caseId);
  const slots = s.slots
    .map((id, i) => {
      const it = itemOf(id);
      const on = ui.slot === i;
      return `<div class="fb-slot${on ? ' is-on' : ''}${it ? '' : ' is-empty'}">
        <button type="button" class="fb-slot__pick" data-fb="slot" data-i="${i}" aria-pressed="${on}" title="${i + 1} 本目${it ? `：${esc(it.name)}` : '（空き）'}">
          <span class="fb-slot__num">${i + 1}</span>${it ? toolArt(it, {label: false, flat: true}) : '<span class="muted">空き</span>'}
        </button>
        ${it ? `<button type="button" class="fb-slot__out" data-fb="out" data-i="${i}" title="筆箱から出す" aria-label="${i + 1} 本目を筆箱から出す"><span class="ico ico--close" aria-hidden="true"></span></button>` : ''}
      </div>`;
    })
    .join('');
  const owned = s.owned.map(itemOf).filter(Boolean);
  const list = TOOL_KINDS.map((type) => {
    const items = owned.filter((it) => kindOf(it) === type);
    if (!items.length && type === 'pencil') return ''; // シャープペンシルは持っていれば見出しを出す
    // 持っていない種類は、見出しだけの空の欄にせず、ショップのその種類へ案内する（v0.42.4）
    if (!items.length)
      return `<section class="fb-group"><h3>${TYPE_LABEL[type]}</h3><p class="muted fb-none">まだ持っていません。<button type="button" class="link" data-action="nav" data-route="/fudebako?tab=shop&type=${type}">ショップで見る</button></p></section>`;
    return `<section class="fb-group"><h3>${TYPE_LABEL[type]}</h3><div class="fb-grid">
      ${items
        .map((it) => {
          const where = s.slots.indexOf(it.id);
          return `<div class="fb-card${where >= 0 ? ' is-in' : ''}">
            <div class="fb-card__art">${
              isGear(it)
                ? art(it)
                : `<button type="button" class="fb-card__pick" data-action="nav" data-route="${detailRoute(it)}" aria-label="${esc(it.name)}をくわしく見る">${toolArt(it, {label: false, flat: true})}</button>`
            }</div>
            <div class="fb-card__name">${esc(it.name)}</div>
            <div class="muted fb-card__spec">${spec(it)}</div>
            ${sample(it)}
            ${
              where >= 0
                ? `<span class="muted fb-card__state">筆箱の ${where + 1} 本目</span>`
                : `<button type="button" class="btn btn--small" data-fb="put" data-id="${it.id}">${ui.slot + 1} 本目に入れる</button>`
            }
          </div>`;
        })
        .join('')}</div></section>`;
  }).join('');
  const cases = owned.filter((it) => it.type === 'case');
  return `
    <div class="fb-case" style="--case-base: ${kase.base}; --case-trim: ${kase.trim}">
      <div class="fb-case__art">${caseArt(kase, {flat: true})}</div>
      <div class="fb-case__slots">${slots}</div>
    </div>
    <section class="fb-group"><h3>ペンケース</h3><div class="fb-grid fb-grid--cases">
      ${cases
        .map(
          (
            it
          ) => `<button type="button" class="fb-card fb-card--case${it.id === s.caseId ? ' is-in' : ''}" data-fb="case" data-id="${it.id}" aria-pressed="${it.id === s.caseId}">
            <div class="fb-card__art">${caseArt(it, {flat: true})}</div><div class="fb-card__name">${esc(it.name)}</div>
            ${it.id === s.caseId ? '<span class="muted fb-card__state">使っています</span>' : ''}</button>`
        )
        .join('')}
    </div></section>
    ${list}`;
}

// ---- ショップ ----

/** 値段の札（持っていれば「持っています」） */
function priceTag(item, owned) {
  if (owned) return '<span class="shop-tag shop-tag--own">✓ 持っています</span>';
  // 有料の品：売り始めるまでは値段を出さず、「有料」「発売前」の札だけ（買えるように見せない）
  if (isPaid(item) && !PAID_ON_SALE)
    return '<span class="shop-tag shop-tag--paid">有料</span><span class="shop-tag shop-tag--soon">発売前</span>';
  const t = tierOf(item.price);
  return `${isPaid(item) ? '<span class="shop-tag shop-tag--paid">有料</span>' : ''}<span class="shop-tag shop-tag--${t.id}">${priceLabel(item)}</span>`;
}
/** まだ買えない品か（有料の品で、売り始めていない） */
const notOnSale = (it) => isPaid(it) && !PAID_ON_SALE;
/** 色の丸：外が軸の色、中がインクの色（ペンケースは外が本体、中が飾り） */
const dotStyle = (it) =>
  it.base
    ? `--body:${it.base};--ink:${it.trim}`
    : `--body:${it.body ?? it.color ?? '#c9ced6'};--ink:${it.color ?? '#8a929e'}`;
/** 札の右下の丸：シリーズの色ちがい（押すと札の品が変わる）。多機能ペンは芯の色（押せない） */
function dots(series, picked) {
  if (series.items.length === 1 && picked.refills)
    return `<span class="shop-dots" title="芯の色">${picked.refills.map((r) => `<span class="shop-dot shop-dot--static" style="--body:${r.color};--ink:${r.color}" title="${esc(r.name)}"></span>`).join('')}</span>`;
  if (series.items.length === 1) return '';
  return `<span class="shop-dots" role="group" aria-label="色">${series.items
    .map(
      (it) =>
        `<button type="button" class="shop-dot${it.id === picked.id ? ' is-on' : ''}" data-shop="pick" data-series="${esc(series.id)}" data-id="${esc(it.id)}" style="${dotStyle(it)}" title="${esc(it.name)}" aria-pressed="${it.id === picked.id}"><span class="sr-only">${esc(it.name)}</span></button>`
    )
    .join('')}</span>`;
}
/** シリーズで選んでいる品（選んでいなければ、シリーズの最初の品＝代表の色） */
function pickedOf(series) {
  const id = ui.shop.pick[series.id];
  return series.items.find((it) => it.id === id) ?? series.items[0];
}
/** 札の下のボタン：持っている・カートに入っている・カートへ入れる */
function cartAction(it, s) {
  if (s.owned.includes(it.id)) return '';
  if (notOnSale(it)) return '<span class="muted shop-card__state">まだ購入できません</span>';
  if (cart.has(it.id))
    return `<span class="muted shop-card__state">カートに入っています</span><button type="button" class="btn btn--small" data-action="nav" data-route="/fudebako/cart">カートを見る</button>`;
  return `<button type="button" class="btn btn--small${it.price ? ' btn--primary' : ''}" data-shop="cart" data-id="${esc(it.id)}">${ICON.cart} カートへ入れる</button>`;
}
function ribbons(it) {
  const r = [];
  if (it.featured) r.push('<span class="shop-ribbon shop-ribbon--new">新着</span>');
  if (it.art === 'model' && it.maker) r.push('<span class="shop-ribbon shop-ribbon--3d">3D で見られる</span>'); // ポイントの品はみな 3D なので、有料の品（アトリエ）だけに付ける
  return r.length ? `<span class="shop-ribbons">${r.join('')}</span>` : '';
}
/** 持っている色を選んでいるときの札の下：ほかに持っていない色があれば、その数 */
function ownedNote(series, has) {
  if (series.items.length === 1) return '';
  const rest = series.items.filter((x) => !has.has(x.id)).length;
  return `<span class="muted shop-card__state">${rest ? `ほかに ${rest} 色` : '全色持っています'}</span>`;
}
/** シリーズの札 */
function seriesCard(series, s) {
  const has = new Set(s.owned);
  const it = pickedOf(series);
  const owned = has.has(it.id);
  const tier = tierOf(it.price);
  const sub = [it.maker ?? 'パレットノート'];
  if (series.items.length > 1) sub.push(it.name);
  if (series.items.length > 1 && feelLabel(it))
    sub.push(`書き味：${feelLabel(it)}`); // 公式のボールペン（3 段階）
  else if (it.refills) sub.push(`2&1・替え芯 ${it.refill} 規格`);
  else if (it.type === 'case') sub.push(CASE_INFO[it.style]?.short ?? '');
  else if (it.type === 'pouch') sub.push(POUCH_INFO[it.style]?.short ?? '');
  else if (it.type === 'notebook')
    sub.push(
      ...(gapFixed(it.format) ? [] : [formatSpec({format: it.format})]),
      FORMATS[it.format]?.landscape ? 'A4 横' : 'A4'
    );
  else if (it.note) sub.push(it.note);
  else if (it.pencil) sub.push(`芯 ${it.lead}`);
  else if (feelLabel(it)) sub.push(`書き味：${feelLabel(it)}`);
  else if (it.type === 'marker') sub.push(it.thick ? '太め' : 'ふつう');
  else if (it.type === 'hider') sub.push('赤シートで隠れる');
  else if (it.type === 'lasso') sub.push('囲んで選ぶ・動かす');
  else if (it.type === 'ai') sub.push('囲む・線を引くと AI に聞ける');
  return `<article class="shop-card shop-card--${tier.id}${owned ? ' is-owned' : ''}" data-series="${esc(series.id)}">
    ${ribbons(it)}
    <button type="button" class="shop-card__stage" data-action="nav" data-route="${detailRoute(it)}" aria-label="${esc(it.name)}をくわしく見る">${it.type === 'notebook' ? `<span class="nb-shop-art">${cardArt(it, {format: it.format}, {cover: 50, page: 66})}</span>` : thumb(it)}</button>
    <button type="button" class="shop-card__name" data-action="nav" data-route="${detailRoute(it)}">${esc(series.name)}</button>
    <div class="muted shop-card__spec">${sub.map(esc).join('・')}</div>
    <div class="shop-card__foot">${priceTag(it, owned)}${dots(series, it)}</div>
    <div class="shop-card__act">${owned ? ownedNote(series, has) : cartAction(it, s)}</div>
  </article>`;
}

/** 検索の言葉がシリーズに当たるか（名前・メーカー・色ちがいの名前・字幅・種類・3D） */
function matches(series, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [
    series.name,
    series.maker,
    TYPE_LABEL[series.type],
    ...series.items.flatMap((it) => [it.name, feelLabel(it) ?? '', it.art === 'model' ? '3d' : '', it.refill ?? ''])
  ]
    .join(' ')
    .toLowerCase();
  return words.every((w) => hay.includes(w));
}
/**
 * ショップに出すシリーズ。App Store で配る版（iPad・Mac App Store）は、円の値段の付いた品（有料の品・発売前）を出さない
 * （アプリの中で売る品は App Store の課金でしか売れない。審査の決まり 3.1.1。v0.46.2）
 */
const STORE = appStoreEdition();
const shopSeries = () =>
  STORE
    ? allSeries()
        .map((se) => ({...se, items: se.items.filter((it) => !isPaid(it))}))
        .filter((se) => se.items.length)
    : allSeries();
/** シリーズの棚：有料の品のシリーズは「購入する品」、ほかは「ポイントで交換」 */
const shelfOf = (se) => (se.items.every(isPaid) ? 'paid' : 'points');
/** 絞り込みと並び替えをかけたシリーズの一覧 */
function filtered(s) {
  const f = ui.shop;
  const has = new Set(s.owned);
  let list = shopSeries().filter((se) => {
    if (shelfOf(se) !== f.shelf) return false;
    if (f.type !== 'all' && se.type !== f.type) return false;
    if (f.unowned && se.items.every((it) => has.has(it.id))) return false;
    return matches(se, f.q);
  });
  // 値段の順：ポイントの品と円の品は比べられないので、安い順はポイントの品（pt の順）→ 円の品（円の順）、高い順はその逆
  const cost = (se) => {
    const yenMin = Math.min(...se.items.map((it) => it.price || Infinity));
    return yenMin < Infinity ? [1, yenMin] : [0, Math.min(...se.items.map((it) => it.points || Infinity))];
  };
  const byCost = (a, b) => cost(a)[0] - cost(b)[0] || cost(a)[1] - cost(b)[1];
  if (f.sort === 'cheap') list = [...list].sort(byCost);
  else if (f.sort === 'dear') list = [...list].sort((a, b) => byCost(b, a));
  else if (f.sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  return list;
}
/** 検索の結果（札の一覧と件数）。検索欄に字を打つたびにここだけ描き直す */
function results(s) {
  const list = filtered(s);
  if (!list.length)
    return `<p class="muted shop-empty">当てはまる文房具がありません。<button type="button" class="btn btn--small" data-shop="reset">絞り込みを外す</button></p>`;
  const all = shopSeries()
    .filter((se) => shelfOf(se) === ui.shop.shelf)
    .reduce((k, se) => k + se.items.length, 0);
  const n = list.reduce((k, se) => k + se.items.length, 0);
  return `<p class="muted shop-count">${n === all ? `全 ${all} 点` : `${n} 点（全 ${all} 点）`}</p>
    <div class="shop-grid">${list.map((se) => seriesCard(se, s)).join('')}</div>`;
}
const chip = (what, v, label, on) =>
  `<button type="button" class="shop-chip${on ? ' is-on' : ''}" data-shop="${what}" data-v="${v}" aria-pressed="${on}">${label}</button>`;
/**
 * 上の帯。検索・絞り込み中は出さない。
 * ポイントの棚：次に交換できる品までの距離（いちばん近い、まだ持っていない品）。購入する品の棚：新しく入る品（featured）
 */
function hero(s) {
  const f = ui.shop;
  if (f.q || f.type !== 'all' || f.unowned) return '';
  const items = shopSeries()
    .filter((se) => shelfOf(se) === f.shelf)
    .flatMap((se) => se.items);
  if (f.shelf === 'points') {
    const have = balance();
    const rest = items.filter((x) => x.points > 0 && !s.owned.includes(x.id) && !cart.has(x.id));
    if (!rest.length) return '';
    // いま交換できる品があれば、その中でいちばん高い品。なければ、いちばん近い品
    const can = rest.filter((x) => x.points <= have).sort((a, b) => b.points - a.points)[0];
    const it = can ?? [...rest].sort((a, b) => a.points - b.points)[0];
    const lead = can ? 'いまのポイントで交換できます' : `あと ${pt(it.points - have)} で交換できます`;
    return `<section class="shop-hero shop-hero--points" aria-label="つぎの 1 つ">
    <div class="shop-hero__text">
      <span class="shop-hero__pill">${esc(lead)}</span>
      <h3>${esc(it.name)}</h3>
      <p>書く・読む・確かめるとポイントがたまります。<button type="button" class="link" data-action="nav" data-route="/fudebako/points">もらい方を見る</button></p>
      <div class="shop-hero__act">${priceTag(it, false)}${can ? cartAction(it, s) : ''}<button type="button" class="btn btn--small" data-action="nav" data-route="${detailRoute(it)}">くわしく見る</button></div>
    </div>
    <div class="shop-hero__art">${art(it, {foot: false})}</div>
  </section>`;
  }
  const it = items.find((x) => x.featured);
  if (!it) return '';
  const owned = s.owned.includes(it.id);
  return `<section class="shop-hero shop-hero--${tierOf(it.price).id}" aria-label="${PAID_ON_SALE ? '新しく入りました' : '発売前の品'}">
    <div class="shop-hero__text">
      <span class="shop-hero__pill">${PAID_ON_SALE ? '新しく入りました' : '発売前'}</span>
      <h3>${esc(it.name)}</h3>
      <p>${esc(it.maker)}。${it.refills ? '黒・赤のボールペンと 0.5 のシャープが 1 本に。' : ''}</p>
      <div class="shop-hero__act">${priceTag(it, owned)}${owned ? '' : cartAction(it, s)}<button type="button" class="btn btn--small" data-action="nav" data-route="${detailRoute(it)}">くわしく見る</button></div>
    </div>
    <div class="shop-hero__art">${art(it, {foot: false})}</div>
  </section>`;
}
/** ショップ：帯・検索・絞り込み・シリーズの札 */
function shop(s) {
  if (STORE && ui.shop.shelf !== 'points') ui.shop = {...ui.shop, shelf: 'points'}; // App Store の版には有料の棚がない
  const f = ui.shop;
  // 種類の絞り込みは、開いている棚にある種類だけ出す
  const inShelf = new Set(
    shopSeries()
      .filter((se) => shelfOf(se) === f.shelf)
      .map((se) => se.type)
  );
  const types = TYPES.filter((t) => inShelf.has(t));
  const tab = (k, label) =>
    `<button type="button" role="tab" class="shop-shelf__tab" aria-selected="${f.shelf === k}" data-shop="shelf" data-v="${k}">${label}</button>`;
  return `<div class="shop">
    ${STORE ? '' : `<div class="shop-shelf" role="tablist" aria-label="棚">${tab('points', 'ポイントで交換')}${tab('paid', '購入する品<span class="shop-tag shop-tag--paid">有料</span>')}</div>`}
    ${hero(s)}
    <div class="shop-toolbar" role="search">
      <div class="shop-toolbar__row">
        <label class="shop-search">${ICON.search}<input id="shop-q" type="search" value="${esc(f.q)}" placeholder="ペンやメーカーの名前でさがす" aria-label="文房具をさがす" autocomplete="off" /></label>
        <label class="shop-sort"><span class="sr-only">並び替え</span><select id="shop-sort" data-shop="sort">${Object.entries(
          SORTS
        )
          .map(([k, v]) => `<option value="${k}"${f.sort === k ? ' selected' : ''}>${v}</option>`)
          .join('')}</select></label>
      </div>
      <div class="shop-chips">
        <span class="muted shop-chips__label">種類</span>${chip('type', 'all', 'すべて', f.type === 'all')}${types.map((t) => chip('type', t, TYPE_LABEL[t], f.type === t)).join('')}
        <span class="shop-chips__sep"></span>${chip('unowned', f.unowned ? '0' : '1', 'まだ持っていないものだけ', f.unowned)}
      </div>
    </div>
    ${f.shelf === 'paid' && !PAID_ON_SALE ? '<p class="muted shop-note">有料の品は発売前です。まだ購入できません（請求は発生しません）。買い切りで販売する予定です。</p>' : ''}
    <div id="shop-results">${results(s)}</div>
  </div>`;
}

/** 入手のボタン（詳細ページ）：持っていなければ「カートへ入れる」、持っていれば筆箱に入れる・入っている場所 */
function buyButtons(s, it) {
  if (!s.owned.includes(it.id) && notOnSale(it))
    return '<span class="muted">発売前の品です。まだ購入できません。</span>';
  if (!s.owned.includes(it.id))
    return cart.has(it.id)
      ? `<span class="muted">カートに入っています</span><button type="button" class="btn btn--primary" data-action="nav" data-route="/fudebako/cart">カートを見る</button>`
      : `<button type="button" class="btn btn--primary" data-shop="cart" data-id="${esc(it.id)}">${ICON.cart} カートへ入れる</button>`;
  if (it.type === 'notebook')
    return `<button type="button" class="btn btn--primary" data-action="nav" data-route="${NOTES}&base=${encodeURIComponent(it.id)}">調節してマイノートに</button>
      <button type="button" class="btn" data-action="nav" data-route="${NOTES}">持ち物のノートへ</button>`;
  if (isGear(it)) return useButton(s, it);
  const where = s.slots.indexOf(it.id);
  if (where >= 0) return `<span class="muted">筆箱の ${where + 1} 本目に入っています</span>`;
  const at = s.slots.indexOf(null);
  return at >= 0
    ? `<button type="button" class="btn btn--primary" data-fb="put" data-id="${it.id}" data-at="${at}">筆箱の ${at + 1} 本目に入れる</button>
      <button type="button" class="btn" data-action="nav" data-route="/fudebako">筆箱で選ぶ</button>`
    : swapButtons(s, it);
}
/** 1 つだけ選ぶ持ち物（ペンケース・ポーチ・電卓・タイマー）：使っている／「この○○を使う」 */
function useButton(s, it, small = false) {
  const label = TYPE_LABEL[it.type];
  return s[GEAR[it.type]] === it.id
    ? `<span class="muted">${small ? '使っています' : `この${label}を使っています`}</span>`
    : `<button type="button" class="btn${small ? ' btn--small' : ''}" data-fb="gear" data-id="${esc(it.id)}">この${label}を使う</button>`;
}
/** 筆箱がいっぱいのとき：何本目と入れ替えるかのボタン（丸は今そこにある品のインクの色。出した品は持ち物に残る） */
function swapButtons(s, it) {
  return `<span class="fb-swap" role="group" aria-label="筆箱の何本目と入れ替えるか"><span class="muted fb-swap__label">筆箱はいっぱいです。入れ替える場所：</span>${s.slots
    .map((id, i) => {
      const old = itemOf(id);
      return `<button type="button" class="fb-swap__slot" data-fb="put" data-id="${esc(it.id)}" data-at="${i}" title="${i + 1} 本目（${esc(old?.name ?? '空き')}）と入れ替える"><span class="fb-swap__dot" style="background:${old?.color ?? 'transparent'}"></span>${i + 1}</button>`;
    })
    .join('')}</span>`;
}

/** 文房具の詳細ページ：大きな絵（3D モデルは拡大・回転）・説明・線の見本・色ちがい・入手・試し書き */
function detail(s, id) {
  const it = itemOf(id);
  // App Store の版には有料の品を出さない（持っていなければ。前の版で手に入れた品は見られる）
  if (!it || (STORE && isPaid(it) && !s.owned.includes(it.id))) return `<p class="muted">その文房具はありません。</p>`;
  const rows = [];
  if (it.type !== 'notebook') rows.push(['種類', typeLabel(it)]); // ノートは名前と表紙でわかる
  if (it.refills) {
    rows.push([
      'しくみ',
      `${it.refills.length - it.refills.filter((r) => r.sharp).length}&${it.refills.filter((r) => r.sharp).length}（同じ場所をもう一度押すと次の芯に回ります）`
    ]);
    rows.push(['替え芯', `${esc(it.refill)} 規格`]);
  } else if (it.pencil) {
    rows.push(['芯', it.lead]);
    rows.push(['しくみ', 'ノック式の製図用。細い金属のパイプ・アヤ目のローレットのグリップ・硬度の窓']);
  } else if (it.type === 'pen') {
    // 公式のボールペン（v0.16.23）：書き味は 3 段階（硬い＝筆圧なし・普通・滑らか）
    if (feelLabel(it)) rows.push(['書き味', it.even ? '硬い（筆圧なし）' : feelLabel(it)]);
  }
  // 書くペン（v0.16.22）：太さは 0.3・0.5・0.7 から選べる
  if (it.type === 'pen') {
    rows.push(['太さ', `${PEN_SIZES.join('・')} mm から選べます`]);
  }
  if (it.type === 'marker') rows.push(['太さ', it.thick ? '太め' : 'ふつう']);
  else if (it.type === 'hider') rows.push(['色', '赤シートで隠れる色']);
  else if (it.type === 'lasso')
    rows.push([
      '使い方',
      '筆箱に入れて持ち、書き込みをなぞって囲むと選べます（ペンの線も）。囲みの中をつかむとまとめて動き、右下のつまみで大きさを変えられます。色の変更・複製・「消す」もできます'
    ]);
  else if (it.type === 'ai')
    rows.push([
      '使い方',
      '資料・ノートの画面の上の「AI ペン」で持つか、筆箱に入れて持ちます。わからない所を囲むか、下に線を引くと、Palette AI に質問できます。答えは資料を優先し、足りない所は一般的な知識（とウェブ検索）で補います。AI の設定（設定 → AI・クイズ）が要ります'
    ]);
  else if ((it.type === 'case' && CASE_INFO[it.style]) || (it.type === 'pouch' && POUCH_INFO[it.style])) {
    const c = (it.type === 'case' ? CASE_INFO : POUCH_INFO)[it.style];
    rows.push(['素材', c.material], ['つくり', c.build], ['大きさ', `${c.size}（長さ × 幅 × 高さ）`]);
  } else if (it.note) rows.push(['見た目', it.note]);
  if (it.type === 'notebook')
    rows.push(
      // 罫の幅が名前に書いてあるノートは、名前と同じことになるので罫の行を出さない
      ...(gapFixed(it.format) ? [] : [['罫', esc(formatSpec({format: it.format}))]]),
      ['ページ', FORMATS[it.format]?.landscape ? 'A4 横' : 'A4 縦']
    );
  const samples = it.refills
    ? `<ul class="fb-refills">${it.refills
        .map(
          (r) =>
            `<li><span>${esc(r.name)}</span><svg class="fb-sample" viewBox="0 0 120 24" aria-hidden="true"><path fill="${r.color}" d="${strokePath(wave(6, 40), r.width * 1.6)}"/></svg></li>`
        )
        .join('')}</ul>`
    : sample(it);
  const sib = siblingsOf(it);
  const colors =
    sib.length > 1
      ? `<h3 class="fb-detail__sub">色ちがい</h3><div class="shop-dots shop-dots--big" role="list">${sib
          .map(
            (x) =>
              `<button type="button" class="shop-dot${x.id === it.id ? ' is-on' : ''}" data-action="nav" data-route="${detailRoute(x)}" style="${dotStyle(x)}" title="${esc(x.name)}" aria-current="${x.id === it.id}"><span class="sr-only">${esc(x.name)}</span></button>`
          )
          .join('')}</div>`
      : '';
  return `<div class="fb-detail" data-model-box>
      <div class="fb-detail__stage">${art(it, {big: true})}</div>
      <div class="fb-detail__info">
        ${ribbons(it)}
        <h2>${esc(it.name)}</h2>
        ${it.maker ? `<p class="muted fb-detail__maker">${esc(it.maker)}</p>` : ''}
        <p class="fb-detail__price">${priceTag(it, s.owned.includes(it.id))}${
          s.owned.includes(it.id)
            ? ''
            : notOnSale(it)
              ? '<span class="muted">買い切りで販売する予定です</span>'
              : it.price
                ? '<span class="muted">税込・買い切り</span>'
                : it.points
                  ? `<span class="muted">いま ${pt(balance())} 持っています</span>`
                  : ''
        }</p>
        <dl class="fb-spec">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
        ${colors}
        ${it.type === 'notebook' ? notebookPages(it) : ''}
        ${samples ? `<h3 class="fb-detail__sub">${it.type === 'lasso' || it.type === 'ai' ? '使ったところ' : '書いた線'}</h3>${samples}` : ''}
        <div class="fb-detail__buy">${buyButtons(s, it)}</div>
      </div>
    </div>
    ${tryout(it)}`;
}

/** ノートの詳細ページ：ページ全体と、罫線の見える拡大、試し書きのボタン（実際の大きさで開いて書ける） */
function notebookPages(it) {
  const d = {format: it.format};
  const crop = cropOf(d);
  return `    <div class="nb-detail-pages">
      <figure class="nb-detail-page">${pageSvg(d, {width: 230, thumb: true})}</figure>
      <figure class="nb-detail-page nb-detail-page--zoom">${pageSvg(d, {width: 170, crop})}</figure>
    </div>
    <p><button type="button" class="btn" data-nb-try="${esc(it.id)}">試し書き</button></p>`;
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-nb-try]');
  const it = b && itemOf(b.dataset.nbTry);
  if (it?.type === 'notebook') openNoteTry({format: it.format}, it.name);
});

// ---- カート・レジ・注文完了 ----

/** カートの中身（持っている品・ない品は外す） */
function cartItems(s) {
  // 発売前の有料の品は、カートに残っていても外す（前の版で入れたもの）
  cart.prune((id) => itemOf(id) && !s.owned.includes(id) && !notOnSale(itemOf(id)));
  return cart.ids().map(itemOf);
}
/** カート・注文の行の説明（シリーズ・軸の作り・字幅など。アトリエの品は spec にシリーズの名前が入るので重ねない） */
const rowSpec = (it) =>
  [it.atelier ? '' : (it.maker ?? 'パレットノート'), spec(it) || typeLabel(it)].filter(Boolean).join('・');
const orderRow = (it, {remove = false} = {}) =>
  `<li class="shop-row">
    <button type="button" class="shop-row__art" data-action="nav" data-route="${detailRoute(it)}" aria-label="${esc(it.name)}をくわしく見る">${thumb(it)}</button>
    <div class="shop-row__text"><div class="shop-row__name">${esc(it.name)}</div><div class="muted">${rowSpec(it)}</div></div>
    <div class="shop-row__price">${priceLabel(it)}</div>
    ${remove ? `<button type="button" class="btn btn--small btn--quiet" data-shop="remove" data-id="${esc(it.id)}" aria-label="${esc(it.name)}をカートから外す">外す</button>` : ''}
  </li>`;
/** 合計：円とポイントは別々に（両方あれば 2 行） */
const totals = (items) => {
  const ids = items.map((it) => it.id);
  const total = cartTotal(ids);
  const points = cartPoints(ids);
  const sums = [];
  if (points || !total)
    sums.push(`<dt class="shop-total__sum">合計（ポイント）</dt><dd class="shop-total__sum">${pt(points)}</dd>`);
  if (total) sums.push(`<dt class="shop-total__sum">合計（円）</dt><dd class="shop-total__sum">${yen(total)}</dd>`);
  return `<dl class="shop-total"><dt>${items.length} 点</dt><dd></dd>${sums.join('')}</dl>`;
};
/** ポイントの足りる・足りないの説明（カート・レジ） */
function pointsNote(items) {
  const need = cartPoints(items.map((it) => it.id));
  if (!need) return '';
  const have = balance();
  return have >= need
    ? `<p class="muted shop-side__note">ポイント：いま ${pt(have)} → 買ったあと ${pt(have - need)}</p>`
    : `<p class="shop-side__short" role="alert">ポイントが ${pt(need - have)} 足りません（いま ${pt(have)}）。<button type="button" class="btn btn--small btn--quiet" data-action="nav" data-route="/fudebako/points">ためかた</button></p>`;
}
/** カート */
function cartPage(s) {
  const items = cartItems(s);
  if (!items.length)
    return `<h3 class="shop-h">カート</h3><p class="muted">カートは空です。</p><p><button type="button" class="btn" data-action="nav" data-route="${SHOP}">ショップへ</button></p>`;
  return `<h3 class="shop-h">カート</h3>
    <div class="shop-checkout">
      <ul class="shop-rows">${items.map((it) => orderRow(it, {remove: true})).join('')}</ul>
      <aside class="shop-side">
        ${totals(items)}
        ${pointsNote(items)}
        <button type="button" class="btn btn--primary shop-side__go" data-action="nav" data-route="/fudebako/checkout">レジへ進む</button>
        <button type="button" class="btn" data-action="nav" data-route="${SHOP}">買い物を続ける</button>
      </aside>
    </div>`;
}
/** レジ：注文内容と支払い（円の品があればデモのカードの入力。ポイントの品は残高から引く） */
function checkout(s) {
  const items = cartItems(s);
  if (!items.length) return cartPage(s);
  const total = cartTotal(items.map((it) => it.id));
  const points = cartPoints(items.map((it) => it.id));
  const short = points > balance();
  const pointsPart = points
    ? `<div class="shop-pay__points"><b>${ICON.coin} ポイントで払う</b>${pointsNote(items)}</div>`
    : '';
  const label = [points ? pt(points) : '', total ? yen(total) : ''].filter(Boolean).join(' ＋ ');
  // デモ決済：カードの情報は入れない・受け取らない（実際の請求はない）。押すとそのまま注文になる
  const pay = `<div class="shop-pay"><h4>支払い</h4>
      ${total && !STORE ? '<div class="shop-pay__demo"><b>デモ決済</b><span>α 版の試しの支払いです。カードの番号などは入れません。実際の請求はなく、注文の記録に「デモ」と残るだけです。</span></div>' : ''}
      ${pointsPart || (total ? '' : '<p class="muted">支払いのない品だけです。</p>')}
      <button type="button" class="btn btn--primary shop-side__go" data-shop="buy"${short ? ' disabled' : ''}>${total ? `${label} をデモで支払う` : points ? `${pt(points)} で買う` : '受け取る'}</button>
    </div>`;
  return `<h3 class="shop-h">レジ</h3>
    <div class="shop-checkout">
      <div>
        <h4>注文内容</h4>
        <ul class="shop-rows">${items.map((it) => orderRow(it)).join('')}</ul>
        ${totals(items)}
      </div>
      <aside class="shop-side">${pay}</aside>
    </div>`;
}
/** 注文完了：注文の記録と、筆箱に入れるボタン */
function orderPage(s, id) {
  const o = (state.data.orders ?? []).find((x) => x.id === id);
  if (!o)
    return `<p class="muted">その注文はありません。</p><p><button type="button" class="btn" data-action="nav" data-route="${SHOP}">ショップへ</button></p>`;
  const at = new Date(o.at).toLocaleString('ja-JP', {dateStyle: 'medium', timeStyle: 'short'});
  const payLabel = [
    o.points ? `ポイント ${pt(o.points)}` : '',
    o.payment.method === 'demo' ? PAYMENT_METHODS.demo : o.payment.method === 'free' ? '支払いなし' : ''
  ]
    .filter(Boolean)
    .join('・');
  const cost = (x) => (x.price ? yen(x.price) : x.points ? pt(x.points) : '無料');
  const empty = s.slots.indexOf(null);
  const rows = o.items
    .map((x) => {
      const it = itemOf(x.id);
      if (!it)
        return `<li class="shop-row"><div class="shop-row__text">${esc(x.name)}</div><div class="shop-row__price">${cost(x)}</div></li>`;
      let act = '';
      if (it.type === 'notebook')
        act = `<button type="button" class="btn btn--small" data-action="nav" data-route="${NOTES}&base=${encodeURIComponent(it.id)}">調節してマイノートに</button>`;
      else if (isGear(it)) act = useButton(s, it, true);
      else {
        const where = s.slots.indexOf(it.id);
        act =
          where >= 0
            ? `<span class="muted">筆箱の ${where + 1} 本目</span>`
            : empty >= 0
              ? `<button type="button" class="btn btn--small" data-fb="put" data-id="${it.id}" data-at="${empty}">筆箱の ${empty + 1} 本目に入れる</button>`
              : swapButtons(s, it);
      }
      return `<li class="shop-row">
        <button type="button" class="shop-row__art" data-action="nav" data-route="${detailRoute(it)}" aria-label="${esc(it.name)}をくわしく見る">${thumb(it)}</button>
        <div class="shop-row__text"><div class="shop-row__name">${esc(it.name)}</div><div class="muted">${esc(it.maker ?? 'パレットノート')}</div></div>
        <div class="shop-row__price">${cost(x)}</div>
        <div class="shop-row__act">${act}</div>
      </li>`;
    })
    .join('');
  return `<div class="shop-done">
      <h3 class="shop-h">ご注文ありがとうございます</h3>
      <p class="muted">注文番号 <code>${esc(o.id)}</code>・${esc(at)}・${esc(payLabel)}</p>
      <ul class="shop-rows">${rows}</ul>
      <dl class="shop-total">${o.points ? `<dt class="shop-total__sum">合計（ポイント）</dt><dd class="shop-total__sum">${pt(o.points)}</dd>` : ''}${o.total || !o.points ? `<dt class="shop-total__sum">合計（円）</dt><dd class="shop-total__sum">${yen(o.total)}</dd>` : ''}</dl>
      <p class="shop-done__act"><button type="button" class="btn btn--primary" data-action="nav" data-route="/fudebako">持ち物の筆箱へ</button><button type="button" class="btn" data-action="nav" data-route="${SHOP}">ショップへ戻る</button></p>
    </div>`;
}

/** もらい方の横に出す、今日の進み（「今日はもらいました」「今日 2 / 6」） */
function wayToday(kind, p) {
  const today = dayOf();
  if (kind === 'login') return p.lastLogin === today ? '・今日はもらいました' : '';
  if (kind === 'week') {
    const days = (p.writeDays ?? []).filter((d) => weekOf(d) === weekOf(today)).length;
    return p.weekPaid === weekOf(today) ? '・今週はもらいました' : `・今週 ${days} / ${WEEK_DAYS} 日`;
  }
  const limit = DAILY[kind];
  if (!limit) return '';
  const n = p.usedDay === today ? (p.used?.[kind]?.length ?? 0) : 0;
  return limit === 1 ? (n ? '・今日はもらいました' : '') : `・今日 ${n} / ${limit}`;
}

/** ポイントのページ：残高・もらい方（準備中のものも並べる）・履歴 */
function pointsPage() {
  const p = state.data?.points ?? {balance: 0, history: []};
  const ways = Object.entries(EARN)
    .map(
      ([k, w]) => `<li class="pts-way${w.available ? '' : ' is-soon'}">
        <span class="pts-way__name">${esc(w.label)}</span>
        <span class="pts-way__amount">+${pt(w.amount)}</span>
        <span class="muted pts-way__note">${esc(w.note)}${wayToday(k, p)}</span>
        ${w.available ? '' : '<span class="pts-way__soon">準備中</span>'}
      </li>`
    )
    .join('');
  const label = (h) =>
    h.kind === 'shop' ? 'ショップで買い物' : h.kind === 'code' ? 'シークレットコード' : (EARN[h.kind]?.label ?? h.kind);
  const history = p.history.length
    ? `<ul class="pts-history">${p.history
        .slice(0, 50)
        .map(
          (
            h
          ) => `<li><span class="muted">${esc(new Date(h.at).toLocaleString('ja-JP', {dateStyle: 'short', timeStyle: 'short'}))}</span>
            <span>${esc(label(h))}${h.note ? `<span class="muted">（${esc(h.note)}）</span>` : ''}</span>
            <b class="${h.amount < 0 ? 'is-minus' : 'is-plus'}">${h.amount < 0 ? '−' : '+'}${pt(Math.abs(h.amount))}</b></li>`
        )
        .join('')}</ul>`
    : '<p class="muted">まだありません</p>';
  return `<div class="pts">
      <section class="pts-balance"><span class="muted">いまのポイント</span><b>${ICON.coin}${p.balance.toLocaleString('ja-JP')}<small> pt</small></b></section>
      <section><h3 class="shop-h">シークレットコード</h3>
        <form class="pts-code" data-pts-code>
          <label class="sr-only" for="pts-code-input">シークレットコード</label>
          <input class="input" id="pts-code-input" name="code" placeholder="PN-XXXX-XXXX-XXXX" maxlength="40" autocomplete="off" spellcheck="false">
          <button type="submit" class="btn btn--primary">受け取る</button>
        </form>
        <p class="muted pts-code__note">配られたコードを入れると、ポイントがもらえます（1 つのコードは 1 回だけ）。</p>
      </section>
      <section><h3 class="shop-h">ポイントのもらい方</h3><ul class="pts-ways">${ways}</ul></section>
      <section><h3 class="shop-h">履歴</h3>${history}</section>
    </div>`;
}

/** 筆箱のページ（#/fudebako、ショップは #/fudebako?tab=shop、カート #/fudebako/cart、レジ #/fudebako/checkout、注文 #/fudebako/order/<id>、ポイント #/fudebako/points） */
export function renderFudebako(_state, route) {
  const tab = new URLSearchParams(route.split('?')[1] ?? '').get('tab');
  const isShop = tab === 'shop';
  const isPouch = tab === 'pouch';
  const isNotes = tab === 'notes';
  const params = new URLSearchParams(route.split('?')[1] ?? '');
  // ショップの種類の絞り込み（持ち物の「ショップでほかのノートを見る」から）
  if (tab === 'shop' && TYPES.includes(params.get('type'))) ui.shop.type = params.get('type');
  const item = route.match(/^\/fudebako\/item\/([^?]+)/);
  const order = route.match(/^\/fudebako\/order\/([^?]+)/);
  const isCart = /^\/fudebako\/cart(\?|$)/.test(route);
  const isCheckout = /^\/fudebako\/checkout(\?|$)/.test(route);
  const isPoints = /^\/fudebako\/points(\?|$)/.test(route);
  const s = st();
  if (ui.slot < 0 || ui.slot >= SLOTS) ui.slot = 0;
  const inShop = isShop || !!item || !!order || isCart || isCheckout || isPoints;
  const body = item
    ? detail(s, decodeURIComponent(item[1]))
    : order
      ? orderPage(s, decodeURIComponent(order[1]))
      : isCart
        ? cartPage(s)
        : isCheckout
          ? checkout(s)
          : isPoints
            ? pointsPage()
            : isShop
              ? shop(s)
              : isPouch
                ? pouchPage(s)
                : isNotes
                  ? params.get('edit') || params.get('base')
                    ? noteEditor(params)
                    : notesPage()
                  : mine(s);
  // 持ち物（筆箱・ポーチ・ノート）は右上にショップへのボタン。ショップの中は左に「← 持ち物」と見出し（設定の「← ホーム 設定」と同じ並び）、右にカート
  // ショップの中のページ（品・カート・ポイント・注文）は、上の戻るでショップへ（レジはカートへ）。前は上の「‹ 持ち物」と
  // 中の「‹ ショップ」の 2 つが並んでいた（v0.32.9）
  const [backTo, backLabel] = isShop
    ? ['/fudebako', '持ち物']
    : isCheckout
      ? ['/fudebako/cart', 'カート']
      : [SHOP, 'ショップ'];
  const head = inShop
    ? `<div class="fb-head fb-head--shop"><div class="fb-head__title"><button type="button" class="btn-back" data-action="nav" data-route="${backTo}">${backLabel}</button><h2>ショップ</h2></div><div class="fb-head__side">${pointsButton()}${cartButton()}</div></div>`
    : `<div class="fb-head"><h2>持ち物</h2>${tabs(isPouch ? 'pouch' : isNotes ? 'notes' : 'case')}<div class="fb-head__side">${pointsButton()}${shopButton()}</div></div>`;
  return `<div class="fudebako">
    ${head}
    ${body}
  </div>`;
}

async function save(channel, arg, done) {
  const r = await api[channel](arg);
  if (r?.error) return toast(r.error, {error: true});
  state.data.stationery = r.stationery;
  if (r.orders) state.data.orders = r.orders;
  refresh();
  if (done) toast(done);
  return r;
}

/** レジで買う（デモ決済）。終わったら注文完了のページへ */
async function pay(button) {
  const s = st();
  const items = cartItems(s);
  if (!items.length) return toast('カートが空です', {error: true});
  const payment = cartTotal(items.map((it) => it.id)) > 0 ? {method: 'demo'} : null; // 円の品があればデモ決済
  button.disabled = true;
  const label = button.innerHTML;
  button.innerHTML = payment ? '決済を確かめています…' : '受け取っています…';
  if (payment) await new Promise((r) => setTimeout(r, 900)); // デモ：決済に少し時間がかかる様子
  const r = await api['stationery.purchase']({itemIds: items.map((it) => it.id), payment});
  if (r?.error) {
    button.disabled = false;
    button.innerHTML = label;
    return toast(r.error, {error: true});
  }
  state.data.stationery = r.stationery;
  state.data.orders = r.orders;
  if (r.points) state.data.points = r.points;
  cart.clear();
  navigate(`/fudebako/order/${encodeURIComponent(r.order.id)}`);
  toast(
    [
      r.order.points ? `${pt(r.order.points)} を使いました` : '',
      r.order.total ? `${yen(r.order.total)} を支払いました（デモ）` : ''
    ]
      .filter(Boolean)
      .join('・') || '受け取りました'
  );
}

// 検索欄：字を打つたびに結果だけ描き直す（画面全体を描き直すと入力の途中で手が止まるので）
// シークレットコード（ポイントのページ）：入れたコードを本体で確かめて、合えばポイントを足す（main/ipc/state.js の points.redeem）
document.addEventListener('submit', async (e) => {
  const form = e.target.closest?.('[data-pts-code]');
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector('input[name="code"]');
  const code = input.value.trim();
  if (!code) return toast('コードを入れてください', {error: true});
  const btn = form.querySelector('button');
  btn.disabled = true;
  const r = await window.daigaku['points.redeem']({code}).catch((err) => ({error: err.message}));
  btn.disabled = false;
  if (r?.error) return toast(r.error, {error: true});
  input.value = '';
  if (state.data && r.points) state.data.points = r.points; // 上の残高と、このページの残高・履歴に出す
  toast(`${r.label ?? 'シークレットコード'}：${pt(r.gained)} もらいました`);
  refresh();
});

document.addEventListener('input', (e) => {
  const q = e.target.closest('#shop-q');
  if (!q) return;
  ui.shop.q = q.value;
  const box = document.getElementById('shop-results');
  if (box) box.innerHTML = results(st());
  const h = document.querySelector('.shop-hero');
  if (h) h.hidden = !!ui.shop.q.trim();
});
document.addEventListener('change', (e) => {
  const sel = e.target.closest('#shop-sort');
  if (!sel) return;
  ui.shop.sort = sel.value in SORTS ? sel.value : 'rec';
  refresh();
});

document.addEventListener('click', (e) => {
  const sb = e.target.closest('.fudebako [data-shop]');
  if (sb) {
    const what = sb.dataset.shop;
    if (what === 'type') {
      ui.shop.type = sb.dataset.v;
      refresh();
    } else if (what === 'shelf') {
      // 棚を替える：種類の絞り込みは外す（有料の棚にない種類を選んだままにしない）
      ui.shop = {...ui.shop, shelf: sb.dataset.v === 'paid' ? 'paid' : 'points', type: 'all'};
      refresh();
    } else if (what === 'unowned') {
      ui.shop.unowned = sb.dataset.v === '1';
      refresh();
    } else if (what === 'reset') {
      ui.shop = {...ui.shop, q: '', type: 'all', unowned: false};
      refresh();
    } else if (what === 'pick') {
      ui.shop.pick[sb.dataset.series] = sb.dataset.id;
      const card = sb.closest('.shop-card');
      const se = shopSeries().find((x) => x.id === sb.dataset.series);
      if (card && se) card.outerHTML = seriesCard(se, st());
      else refresh();
    } else if (what === 'cart') {
      const it = itemOf(sb.dataset.id);
      if (!it) return;
      if (st().owned.includes(it.id)) return toast(`${it.name} はもう持っています`);
      if (notOnSale(it)) return toast('発売前の品です。まだ購入できません');
      cart.add(it.id);
      refresh();
      toast(`${it.name} をカートに入れました`, {
        action: {label: 'カートを見る', run: () => navigate('/fudebako/cart')},
        untilNavigate: true
      });
    } else if (what === 'remove') {
      cart.remove(sb.dataset.id);
      refresh();
    } else if (what === 'buy') pay(sb);
    return;
  }
  const b = e.target.closest('.fudebako [data-fb]');
  if (!b) return;
  const s = st();
  const i = Number(b.dataset.i);
  const id = b.dataset.id;
  const what = b.dataset.fb;
  if (what === 'slot') {
    ui.slot = i;
    refresh();
  } else if (what === 'out') {
    const slots = [...s.slots];
    slots[i] = null;
    ui.slot = i;
    save('stationery.arrange', {slots});
  } else if (what === 'put') {
    const at = b.dataset.at !== undefined ? Number(b.dataset.at) : ui.slot; // 詳細ページ・注文完了からは空きの場所へ
    const slots = [...s.slots];
    const old = itemOf(slots[at]);
    slots[at] = id;
    const next = slots.indexOf(null);
    save(
      'stationery.arrange',
      {slots},
      `${itemOf(id).name} を ${at + 1} 本目に入れました${old ? `（${old.name} は持ち物に残っています）` : ''}`
    );
    if (next >= 0) ui.slot = next; // 空きがあれば、次はそこへ
  } else if (what === 'case') save('stationery.arrange', {caseId: id});
  else if (what === 'gear') {
    const it = itemOf(id);
    if (it && GEAR[it.type]) save('stationery.arrange', {[GEAR[it.type]]: id});
  }
});
