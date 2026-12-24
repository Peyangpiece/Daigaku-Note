// ライトの購入（docs/PLAN.md「ライト」）：App Store（store）と同期のサーバー（cloud）をつなぐ。iPad と Mac App Store の版で同じものを使う。
// 量を増やすのはサーバー：取引の番号を渡すと、サーバーが Apple に確かめて、アカウントを 5 GB にする（server/plan-worker/src/apple.js）。
// 取引は、サーバーに届いてから「済んだ」と App Store に伝える（store.finish）。届かなければ残り、次に開いたときにまた渡す
//
// store：
//   price()          → App Store が返す値段の文字か null
//   buy(token)       → {state: 'purchased'・'pending'・'cancelled', transaction}（token：サーバーの liteToken）
//   restore()        → [取引の番号]（App Store に聞き直した、有効な購入）
//   pending()        → [取引の番号]（まだ済んでいないもの）
//   finish(番号)・manage()
//   listen(fn)       → 購入の画面の外で届いた取引（更新・保護者の承認）：fn(番号)
const CACHE = 'cloud.lite'; // 最後に聞いたサブスクリプション（つながらないときに出す。端末ごと）

export function createLite({store, cloud, repo, now = () => Date.now(), log = () => {}}) {
  const remember = (usage) => {
    if (usage) repo.setSetting(CACHE, usage.lite ?? null);
  };
  const cached = () => {
    const l = repo.getSetting(CACHE, null);
    return l && Date.parse(l.until) > now() ? l : null;
  };
  const linked = async () => !!(await cloud()?.status())?.linked;

  /** サーバーに渡して、届いたら済んだことにする */
  async function deliver(transaction) {
    remember(await cloud().linkLite(transaction));
    await store.finish(transaction);
  }
  let flushing = null;
  /** 残っている取引を渡す（ログインしていなければ、ログインするまで残す） */
  const flush = () =>
    (flushing ??= (async () => {
      try {
        const ids = await store.pending();
        if (!ids.length || !(await linked())) return;
        for (const id of ids) await deliver(id).catch((e) => log(`lite: ${e.message}`));
      } catch (e) {
        log(`lite: ${e.message}`);
      } finally {
        flushing = null;
      }
    })());
  store.listen(() => flush());

  return {
    flush,
    /** usage：cloud.usage の答え（聞けなければ null） */
    async status(usage) {
      remember(usage);
      const price = await store.price().catch((e) => (log(`lite: ${e.message}`), null));
      // サーバーが購入を確かめられないあいだは、値段を出さない（払っても量が増えないことがないように）
      return {price: usage && !usage.liteToken ? null : price, sub: usage ? (usage.lite ?? null) : cached()};
    },
    async buy() {
      const usage = (await linked()) ? await cloud().usage() : null;
      if (!usage) throw new Error('先に同期にログインしてください');
      if (usage.paid) throw new Error('このアカウントは、もう 5 GB を使えます');
      if (!usage.liteToken) throw new Error('いまは申し込めません。時間をおいて、もう一度試してください');
      const r = await store.buy(usage.liteToken);
      if (r?.state !== 'purchased') return {state: r?.state ?? 'cancelled'};
      try {
        await deliver(r.transaction);
      } catch (e) {
        log(`lite: ${e.message}`);
        if (e.status === 409) throw e; // 別のアカウントの購入
        return {state: 'linking'};
      }
      return {state: 'purchased'};
    },
    async restore() {
      if (!(await linked())) throw new Error('先に同期にログインしてください');
      let last = null;
      let ok = false;
      for (const id of await store.restore())
        try {
          await deliver(id);
          ok = true;
        } catch (e) {
          last = e;
        }
      if (last && !ok) throw last;
    },
    manage: () => store.manage()
  };
}
