// IPC の窓口：ライト（App Store の版の有料プラン。shared/lite.js・docs/PLAN.md「ライト」）。index.js が register を呼ぶ。
// ctx.lite は App Store の購入とのやりとり（ない版では、画面にも出さない）：
//   status()  → {price: '¥350' など App Store が返す文字か null, sub: {until, willRenew} か null}
//   buy()     → {state: 'purchased'・'pending'（保護者の承認待ちなど）・'cancelled'}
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
    const [s, usage] = await Promise.all([
      ctx.lite.status(),
      linked ? ctx.cloud.usage().catch(() => null) : null // つながらない：量は出さない
    ]);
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
