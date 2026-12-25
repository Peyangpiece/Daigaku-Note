// 設定 → データ の「プラン」：ライト（App Store の版の有料プラン。shared/lite.js・docs/PLAN.md「ライト」）。
// いまのプランと使っている量、申し込む・復元する・管理する。値段は App Store が返すものをそのまま出す
import {FREE_BYTES, LITE_BYTES, bytesLabel, liteView} from '../../shared/lite.js';
import {esc, liveBox, toast} from '../ui-kit.js';

const api = window.daigaku;
const day = (iso) => new Date(iso).toLocaleDateString('ja-JP');

/** 使っている量の棒 */
const meter = (u, v) =>
  v.percent == null
    ? ''
    : `<div class="lite__meter${v.near || v.full ? ' lite__meter--near' : ''}" role="meter" aria-label="同期の容量" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${v.percent}" aria-valuetext="${bytesLabel(u.quota)} のうち ${bytesLabel(u.used)}"><span style="width: ${v.percent}%"></span></div>
      <p class="muted">${bytesLabel(u.quota)} のうち ${bytesLabel(u.used)} を使っています</p>
      ${v.full ? '<p class="error-text">容量がいっぱいで、新しいものを同期できません。この端末のデータは消えません。</p>' : v.near ? '<p>同期の容量が残りわずかです。</p>' : ''}`;

/** 無料とライトの違い */
const compare = (price) => `
  <table class="lite__table">
    <thead><tr><td></td><th scope="col">無料</th><th scope="col">ライト</th></tr></thead>
    <tbody>
      <tr><th scope="row">同期の容量</th><td>${bytesLabel(FREE_BYTES)}</td><td><strong>${bytesLabel(LITE_BYTES)}</strong></td></tr>
      <tr><th scope="row">資料・ノートの数</th><td>制限なし</td><td>制限なし</td></tr>
      <tr><th scope="row">料金</th><td>0 円</td><td>${price ? `月 ${esc(price)}` : '—'}</td></tr>
    </tbody>
  </table>`;

const LOGIN =
  '<p>ライトの容量は、同期のアカウントに付きます。先にログインするか、アカウントを作ってください。</p><div class="about__row"><button type="button" class="btn btn--small" data-lite="login">ログイン・アカウントを作る…</button></div>';
const RESTORE = '<button type="button" class="btn btn--small btn--quiet" data-lite="restore">購入を復元</button>';

/** 中身（s：lite.status の答え）。テストから使う */
export function liteHtml(s) {
  const v = liteView(s);
  if (v.plan === 'lite')
    return `<p><strong>ライト</strong>を使っています</p>
      <p class="muted">${s.sub.willRenew ? `次の更新：${day(s.sub.until)}` : `解約済み：${day(s.sub.until)} まで使えます`}</p>
      ${v.needLogin ? LOGIN : s.usage ? meter(s.usage, v) : ''}
      <div class="about__row"><button type="button" class="btn btn--small" data-lite="manage">サブスクリプションを管理</button></div>`;
  if (v.plan === 'site')
    return `<p>このアカウントは、ライトと同じ ${bytesLabel(s.usage.quota)} を使えます${s.usage.until ? `（${day(s.usage.until)} まで）` : ''}</p>
      ${meter(s.usage, v)}<p class="muted">App Store で申し込む必要はありません。</p>`;
  const buy = v.needLogin
    ? LOGIN
    : !s.usage
      ? '<p class="muted">いまの容量を確かめられません。インターネットにつないで、もう一度開いてください。</p>'
      : s.price
        ? `<div class="about__row"><button type="button" class="btn btn--primary" data-lite="buy">ライトにする（月 ${esc(s.price)}）</button></div>`
        : '<p class="muted">App Store につながると申し込めます。</p>';
  return `<p>いまのプラン：<strong>無料</strong></p>
    ${s.usage ? meter(s.usage, v) : ''}
    ${compare(s.price)}
    ${buy}
    <p class="muted lite__terms">1 か月ごとに自動で更新し、Apple アカウントに請求します。解約は、更新日の 24 時間前までに Apple のサブスクリプションの画面でできます。</p>
    <div class="about__row">${RESTORE}<button type="button" class="btn btn--small btn--quiet" data-action="policy">利用規約とプライバシーポリシー</button></div>`;
}

/** 出す。st：もう聞いた答え */
export async function renderLite(box, st = null) {
  if (!liveBox(box)) return;
  const s = st ?? (await api['lite.status']());
  box = liveBox(box);
  if (!box) return;
  if (s?.error) return void (box.textContent = s.error);
  if (!s.available) return void box.closest('section')?.remove();
  box.innerHTML = liteHtml(s);
  for (const b of box.querySelectorAll('[data-lite]'))
    b.onclick = async () => {
      const what = b.dataset.lite;
      // ログインは「同期」の欄と同じ手順（iPad は、サーバーのデータを読み込むかも聞く）
      if (what === 'login')
        return void document.querySelector('#st-cloud [data-cloud="link"], #st-cloud [data-icloud="link"]')?.click();
      const label = b.textContent;
      b.disabled = true;
      if (what === 'buy') b.textContent = 'App Store の画面で確かめてください…';
      if (what === 'restore') b.textContent = '確かめています…';
      const r = await api[`lite.${what}`]();
      b.disabled = false;
      b.textContent = label;
      if (r?.error) return toast(r.error, {error: true});
      if (what === 'manage') return;
      if (what === 'buy') {
        if (r.state === 'purchased') toast('ライトになりました。ありがとうございます');
        else if (r.state === 'linking') toast('お支払いは済みました。サーバーにつながると、自動で 5 GB になります');
        else if (r.state === 'pending') toast('承認を待っています。承認されると、自動でライトになります');
      } else toast(r.status?.sub ? '購入を復元しました' : '復元できる購入はありませんでした');
      renderLite(box, r.status);
    };
}

/** アカウントを消す前の注意：サブスクリプションは、アカウントを消しても止まらない */
export async function liteDeleteNote() {
  const s = await api['lite.status']().catch(() => null);
  return s?.sub?.willRenew
    ? 'ライトの支払いは、アカウントを消しても止まりません。先に「プラン」の「サブスクリプションを管理」から解約してください。'
    : '';
}
