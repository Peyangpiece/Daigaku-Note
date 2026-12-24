// IPC の窓口：ライト（App Store の版の有料プラン。shared/lite.js・docs/PLAN.md「ライト」）。index.js が register を呼ぶ。
// ctx.lite（main/lite.js）は App Store の購入とのやりとり（ない版では、画面にも出さない）：
//   status(usage) → {price: '¥350' など App Store が返す文字か null, sub: {until, willRenew} か null}。usage：cloud.usage の答え
//   buy()     → {state: 'purchased'・'linking'（払ったが、サーバーに届いていない）・'pending'（保護者の承認待ちなど）・'cancelled'}
//   restore() → 購入の復元（App Store に聞き直す）
//   manage()  → Apple のサブスクリプションの管理画面を開く

export function register({handle, ctx}) {
  const lite = () => {
    if (!ctx.lite) throw new Error('この版では申し込めません');
    return ctx.lite;
  };
  const status = async () => {
    if (!ctx.lite) return {available: false};
    const linked = !!(await ctx.cloud?.status().catch(() => null))?.linked;
    if (linked) await ctx.lite.flush(); // 前に渡せなかった購入があれば、先に渡す
    const usage = linked ? await ctx.cloud.usage().catch(() => null) : null; // つながらない：量は出さない
    const s = await ctx.lite.status(usage);
    return {available: true, linked, price: s?.price ?? null, sub: s?.sub ?? null, usage: usage ?? null};
  };
  handle('lite.status', status);
  handle('lite.buy', async () => {
    const r = await lite().buy();
    return {state: r?.state ?? 'cancelled', status: await status()};
  });
  handle('lite.restore', async () => {
    await lite().restore();
    return {status: await status()};
  });
  handle('lite.manage', async () => {
    await lite().manage();
    return {ok: true};
  });
}
