// App Store で配る版（iPad・Mac App Store）の表示（v0.46.2）：試験中（α 版）の文・有料の品・外の支払いの話を出さない
import test from 'node:test';
import assert from 'node:assert/strict';
import {PRIVACY, TERMS, policyText, storeTerms} from '../src/shared/policy.js';
import {appStoreEdition} from '../src/shared/profile.js';

test('App Store の版か：iPad のアプリ・Mac App Store の版だけ', () => {
  assert.equal(appStoreEdition(), false);
  for (const daigaku of [{pad: true}, {mas: true}]) {
    globalThis.window = {daigaku};
    try {
      assert.equal(appStoreEdition(), true);
    } finally {
      delete globalThis.window;
    }
  }
  globalThis.window = {daigaku: {}};
  try {
    assert.equal(appStoreEdition(), false);
  } finally {
    delete globalThis.window;
  }
});

test('利用規約：App Store の版は α 版・Stripe・招待コード・有料の品の文を出さない。ほかの項目はそのまま', () => {
  const pc = policyText();
  assert.match(pc, /α 版/);
  assert.match(pc, /Stripe/);
  const store = policyText({appStore: true});
  // 利用規約の部分（プライバシーポリシーは、同期のサーバーの管理の説明として招待コードなどに触れるので、そのまま正しく残す）
  const terms = store.split('プライバシーポリシー')[0];
  for (const word of [/α 版/, /試験中/, /Stripe/, /招待コード/, /サブスクリプション/, /発売前/, /月 300 円/])
    assert.doesNotMatch(terms, word, `App Store の版の規約に ${word} が残っている`);
  assert.doesNotMatch(store, /Stripe|α 版|月 300 円/);
  assert.match(store, /App Store の版には、有料の機能・アプリの中の購入はありません/);
  assert.match(store, /ポイントで交換します/);
  // 項目の数は同じ（番号がずれない）。プライバシーポリシーは有料版の項目だけ除く
  assert.equal(storeTerms().length, TERMS.length);
  assert.equal((store.match(/^\d+\. /gm) ?? []).length, TERMS.length + PRIVACY.length - 1);
});
