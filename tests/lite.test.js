// ライト（App Store の版の有料プラン。shared/lite.js・main/ipc/lite.js・views/lite.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import {FREE_BYTES, LITE_BYTES, bytesLabel, liteView} from '../src/shared/lite.js';
import {FREE_QUOTA, PAID_QUOTA} from '../server/plan-worker/src/sync.js';
import {policyText} from '../src/shared/policy.js';

const free = {used: 5e5, quota: FREE_BYTES, paid: false, until: null};
const paid = {used: 1e9, quota: LITE_BYTES, paid: true, until: '2027-01-24T00:00:00.000Z'};
const sub = {until: '2027-01-24T00:00:00.000Z', willRenew: true};

test('量はサーバーの決まりと同じ', () => {
  assert.equal(FREE_BYTES, FREE_QUOTA);
  assert.equal(LITE_BYTES, PAID_QUOTA);
  assert.equal(bytesLabel(FREE_BYTES), '200 MB');
  assert.equal(bytesLabel(LITE_BYTES), '5 GB');
  assert.equal(bytesLabel(1), '0.1 MB');
  assert.equal(bytesLabel(0), '0 MB');
});

test('申し込めるのは、ログインしていて、まだ有料版でないと分かっているときだけ', () => {
  assert.equal(liteView({linked: false}).canBuy, false);
  assert.equal(liteView({linked: false}).needLogin, true);
  assert.equal(liteView({linked: true, usage: null}).canBuy, false);
  assert.equal(liteView({linked: true, usage: free}).canBuy, true);
  // サイトの版で買った有料版・招待コード：二重に申し込ませない
  assert.deepEqual(
    [liteView({linked: true, usage: paid}).plan, liteView({linked: true, usage: paid}).canBuy],
    ['site', false]
  );
  assert.deepEqual([liteView({linked: true, usage: paid, sub}).plan, liteView({sub}).plan], ['lite', 'lite']);
});

test('残りが少ない・いっぱい', () => {
  const at = (used) => liteView({linked: true, usage: {...free, used}});
  assert.deepEqual([at(1).percent, at(0).percent, at(1.5e8).near], [1, 0, false]);
  assert.deepEqual([at(1.8e8).near, at(1.8e8).full], [true, false]);
  assert.deepEqual([at(3e8).percent, at(3e8).near, at(3e8).full], [100, false, true]);
});

test('画面：外での支払いや、ほかの値段を出さない。値段は App Store が返すもの', async () => {
  globalThis.window = {daigaku: {}};
  let liteHtml;
  try {
    ({liteHtml} = await import('../src/renderer/views/lite.js'));
  } finally {
    delete globalThis.window;
  }
  const base = {available: true, linked: true, price: '¥350', sub: null, usage: free};
  const all = {
    free: liteHtml(base),
    guest: liteHtml({...base, linked: false, usage: null}),
    offline: liteHtml({...base, price: null}),
    lite: liteHtml({...base, sub, usage: paid}),
    ended: liteHtml({...base, sub: {...sub, willRenew: false}, usage: paid}),
    site: liteHtml({...base, usage: paid})
  };
  for (const [k, html] of Object.entries(all))
    assert.doesNotMatch(html, /Stripe|招待コード|300 円|サイト|https?:/, `${k} に外の支払いの話がある`);
  assert.match(all.free, /ライトにする（月 ¥350）/);
  assert.match(all.free, /購入を復元/);
  assert.match(all.free, /自動で更新/);
  assert.match(all.free, /data-action="policy"/);
  assert.doesNotMatch(all.guest, /data-lite="buy"/);
  assert.match(all.guest, /data-lite="login"/);
  assert.doesNotMatch(all.offline, /data-lite="buy"/);
  assert.match(all.lite, /サブスクリプションを管理/);
  assert.match(all.ended, /解約済み/);
  assert.doesNotMatch(all.site, /data-lite="buy"/);
});

test('窓口：購入の部品がない版では使えない。ある版では量も合わせて返す', async () => {
  const {register} = await import('../src/main/ipc/lite.js');
  const open = (ctx) => {
    const h = new Map();
    register({handle: (k, fn) => h.set(k, fn), ctx});
    return h;
  };
  const none = open({});
  assert.deepEqual(await none.get('lite.status')(), {available: false});
  await assert.rejects(async () => none.get('lite.buy')(), /申し込めません/);
  let mine = null;
  const h = open({
    cloud: {status: async () => ({linked: true}), usage: async () => (mine ? paid : free)},
    lite: {
      flush: async () => {},
      status: async () => ({price: '¥350', sub: mine}),
      buy: async () => ((mine = sub), {state: 'purchased'})
    }
  });
  assert.equal((await h.get('lite.status')()).usage.quota, FREE_BYTES);
  const r = await h.get('lite.buy')();
  assert.equal(r.state, 'purchased');
  assert.deepEqual([r.status.sub, r.status.usage.quota], [sub, LITE_BYTES]);
});

test('利用規約：ライトを申し込める版だけ、条件を書く', () => {
  const on = policyText({appStore: true, lite: true}).split('プライバシーポリシー')[0];
  assert.match(on, /自動更新サブスクリプション/);
  assert.match(on, /無料は 200 MB、ライトは 5 GB/);
  assert.doesNotMatch(on, /Stripe|招待コード|月 300 円|有料版|有料の機能・アプリの中の購入はありません/);
  assert.match(policyText({appStore: true}), /有料の機能・アプリの中の購入はありません/);
  assert.match(policyText({appStore: true, lite: true}), /取引の番号だけ/);
  assert.doesNotMatch(policyText({appStore: true, lite: true}), /Stripe/);
  assert.doesNotMatch(policyText(), /ライト/);
});
