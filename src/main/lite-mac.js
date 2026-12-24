// Mac App Store の版の購入（Electron の inAppPurchase。docs/PLAN.md「ライト」）。createLite（lite.js）の store の形にする
import {LITE_PRODUCT} from '../shared/lite.js';

const CANCELLED = 2; // SKErrorPaymentCancelled
/** サブスクリプションの管理（Apple のページ。App Store のアプリが開く） */
export const MANAGE_URL = 'https://apps.apple.com/account/subscriptions';

/** iap：Electron の inAppPurchase。quiet・limit：復元が届き終わったとみなす間・待つ長さの上限（終わりの知らせがないため） */
export function createMacStore({iap, openExternal, quiet = 2000, limit = 30_000}) {
  const open = new Map(); // まだ済んでいない取引：番号 → 日付（済ませるのに使う）
  let onArrive = () => {};
  let buying = null; // 購入の画面を出しているあいだの答え
  let restoring = null;
  iap.on('transactions-updated', (_event, transactions) => {
    let arrived = false;
    for (const t of Array.isArray(transactions) ? transactions : []) {
      if (t.payment?.productIdentifier !== LITE_PRODUCT) continue;
      const id = t.transactionIdentifier;
      if (t.transactionState === 'purchased') {
        open.set(id, t.transactionDate);
        if (buying) buying({state: 'purchased', transaction: id});
        else arrived = true;
      } else if (t.transactionState === 'restored') {
        open.set(id, t.transactionDate);
        if (restoring) restoring(id);
        else arrived = true;
      } else if (t.transactionState === 'deferred') buying?.({state: 'pending'});
      else if (t.transactionState === 'failed') {
        iap.finishTransactionByDate(t.transactionDate);
        buying?.(
          t.errorCode === CANCELLED
            ? {state: 'cancelled'}
            : {error: new Error(t.errorMessage || 'App Store で申し込めませんでした')}
        );
      }
    }
    if (arrived) onArrive();
  });
  let product = null;
  const load = async () => (product ??= (await iap.getProducts([LITE_PRODUCT]))[0] ?? null);

  return {
    price: async () => (iap.canMakePayments() ? ((await load())?.formattedPrice ?? null) : null),
    async buy(token) {
      if (!iap.canMakePayments()) throw new Error('この Mac では、App 内課金が制限されています');
      if (buying) throw new Error('App Store の画面で、前の申し込みを終えてください');
      const done = new Promise((resolve) => (buying = resolve));
      try {
        // username が UUID なら、Apple のサーバーが appAccountToken として残す
        if (!(await iap.purchaseProduct(LITE_PRODUCT, {quantity: 1, username: token})))
          throw new Error('App Store につながりませんでした');
        const r = await done;
        if (r.error) throw r.error;
        return r;
      } finally {
        buying = null;
      }
    },
    restore: () =>
      new Promise((resolve) => {
        const ids = [];
        const end = () => {
          clearTimeout(timer);
          restoring = null;
          resolve(ids.reverse().slice(0, 5)); // 1 か月ごとに 1 つあるので、新しいものから少しだけ
        };
        let timer = setTimeout(end, limit);
        restoring = (id) => {
          ids.push(id);
          clearTimeout(timer);
          timer = setTimeout(end, quiet);
        };
        iap.restoreCompletedTransactions();
      }),
    pending: async () => [...open.keys()].slice(-5),
    async finish(id) {
      const date = open.get(id);
      open.delete(id);
      if (date) iap.finishTransactionByDate(date);
    },
    manage: () => openExternal(MANAGE_URL),
    listen: (fn) => (onArrive = fn)
  };
}
