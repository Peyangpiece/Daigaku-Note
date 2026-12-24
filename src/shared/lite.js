// ライト（App Store の版〔iPad・Mac App Store〕の有料プラン。docs/PLAN.md「ライト」）。App Store の版の機能はもともと数の制限なしで
// 使えるので、ライトで増えるのは同期のサーバーに置ける量だけ。値段は App Store が返すものを出す（ここには書かない）。副作用なし

/** App Store Connect で作る商品の番号（自動更新サブスクリプション・1 か月） */
export const LITE_PRODUCT = 'jp.daigakunote.ipad.lite.monthly';
/** 同期のサーバーに置ける量（server/plan-worker/src/sync.js の FREE_QUOTA・PAID_QUOTA と同じ） */
export const FREE_BYTES = 200_000_000;
export const LITE_BYTES = 5_000_000_000;
/** この割合を超えたら「残りが少ない」と知らせる */
const NEAR = 0.9;

/** 量の書き方（1 GB 未満は MB。小数 1 桁、整数なら小数を付けない） */
export function bytesLabel(n) {
  const v = Math.max(0, Number(n) || 0);
  const [x, unit] = v >= 1e9 ? [v / 1e9, 'GB'] : [v / 1e6, 'MB'];
  const r = v > 0 && x < 0.1 ? 0.1 : Math.round(x * 10) / 10;
  return `${r} ${unit}`;
}

/**
 * 画面に出すものを決める。
 *   linked：同期にログインしているか
 *   sub：App Store のサブスクリプション {until, willRenew} か null
 *   usage：同期のサーバーの量 {used, quota, paid, until} か null（つながらない・ログインしていない）
 * 戻り：{plan: 'free'|'lite'|'site', canBuy, needLogin, percent, near, full}
 *   site：App Store の外で申し込んだ有料版（サイトの版・招待コード）の量が、同じアカウントに付いている。二重に申し込ませない
 */
export function liteView({linked = false, sub = null, usage = null} = {}) {
  const plan = sub ? 'lite' : linked && usage?.paid ? 'site' : 'free';
  const ratio = usage?.quota ? usage.used / usage.quota : null;
  return {
    plan,
    // 量はアカウントに付くので、先にログインしてもらう。量を聞けないときは、もう有料版かもしれないので申し込ませない
    canBuy: plan === 'free' && linked && !!usage,
    needLogin: !linked,
    percent: ratio == null ? null : Math.min(100, Math.max(ratio > 0 ? 1 : 0, Math.round(ratio * 100))),
    near: ratio != null && ratio >= NEAR && ratio < 1,
    full: ratio != null && ratio >= 1
  };
}
