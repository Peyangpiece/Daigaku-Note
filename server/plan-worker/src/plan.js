// 有料版のサブスクリプションを確かめるサーバー（Cloudflare Workers）の中身。docs/PLAN.md「サブスクリプション」。
// Stripe の秘密のキーと、有料版の証明に署名する鍵（招待コードの鍵とは別）だけを持つ。ノートなどのデータは持たない。
// worker.js が Cloudflare の入口で、ここは外とのやりとり（stripe・kv・sign）を受け取って動く（テストで差し替える）
import {CODE_PREFIX, encodePayload, toBase32} from '../../../src/shared/plan.js';

/** アプリが作る見分け用の番号（client_reference_id。Stripe の決まり：英数字・_・- で 200 字まで） */
export const REF = /^[A-Za-z0-9_-]{16,64}$/;
const SUB = /^sub_[A-Za-z0-9]{8,64}$/;
const SESSION = /^cs_(live|test)_[A-Za-z0-9]{8,128}$/;
/** 有料版として扱うサブスクリプションの状態（past_due：支払いをやり直しているあいだ。期間の終わりまで） */
const LIVE = ['active', 'trialing', 'past_due'];
const DAY = 86_400;
const CLAIM_TTL = 7 * DAY;

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** 今の期間の終わり（秒）。Stripe の新しい版は items の中、古い版はサブスクリプションそのものにある */
export const periodEnd = (sub) => sub?.items?.data?.[0]?.current_period_end ?? sub?.current_period_end ?? null;

/**
 * 有料版の証明（招待コードと同じ形の PN1-…）を作る。期限は今の期間の終わりの日（UTC）まで。
 * sign(bytes) → 64 バイトの Ed25519 の署名
 */
export async function makeToken(sub, sign, randomId) {
  const end = periodEnd(sub);
  if (!end) throw new HttpError(500, '期間の終わりが分かりません');
  const payload = encodePayload({id: randomId(), expDays: Math.floor(end / DAY)});
  const sig = await sign(payload);
  const bytes = new Uint8Array(payload.length + sig.length);
  bytes.set(payload);
  bytes.set(sig, payload.length);
  return {
    token: CODE_PREFIX + toBase32(bytes),
    expiresAt: new Date((Math.floor(end / DAY) + 1) * DAY * 1000).toISOString()
  };
}

/**
 * deps：
 *   stripe(method, path, form?) → JSON（失敗は HttpError）
 *   kv：{get(key), put(key, value, {expirationTtl})}
 *   sign(bytes) → Uint8Array(64)
 *   randomId() → uint32
 *   returnUrl：サブスクリプションの管理（Stripe の画面）から戻る先
 */
export function createPlanServer({stripe, kv, sign, randomId, returnUrl}) {
  /** サブスクリプションを読み、アプリの番号（key）と合うか確かめる */
  async function ownedSub(subId, key) {
    if (!SUB.test(String(subId ?? '')) || !REF.test(String(key ?? ''))) throw new HttpError(400, '形が違います');
    const sub = await stripe('GET', `/v1/subscriptions/${subId}`);
    if (sub?.metadata?.pn_key !== key) throw new HttpError(403, 'このサブスクリプションは使えません');
    return sub;
  }
  async function issue(sub) {
    if (!LIVE.includes(sub.status))
      throw new HttpError(410, 'サブスクリプションが終わっています', {status: sub.status});
    const t = await makeToken(sub, sign, randomId);
    return {...t, sub: sub.id, status: sub.status, cancelAtPeriodEnd: !!sub.cancel_at_period_end};
  }
  return {
    /** 支払いが済んだ（Stripe の画面から戻ってきた）：サブスクリプションにアプリの番号を付け、アプリが取りに来るのを待つ */
    async done(sessionId) {
      if (!SESSION.test(String(sessionId ?? ''))) throw new HttpError(400, '形が違います');
      const s = await stripe('GET', `/v1/checkout/sessions/${sessionId}?expand[]=subscription`);
      if (s.mode !== 'subscription' || s.status !== 'complete' || !s.subscription)
        throw new HttpError(409, '支払いがまだ終わっていません');
      const ref = s.client_reference_id;
      if (!REF.test(String(ref ?? ''))) throw new HttpError(400, 'アプリから開いた支払いではありません');
      const sub =
        typeof s.subscription === 'string'
          ? await stripe('GET', `/v1/subscriptions/${s.subscription}`)
          : s.subscription;
      // 番号はサブスクリプションに残す（更新のたびに確かめる）。もう付いていれば、そのまま（同じ支払いの画面を開き直した）
      if (!sub.metadata?.pn_key) await stripe('POST', `/v1/subscriptions/${sub.id}`, {'metadata[pn_key]': ref});
      else if (sub.metadata.pn_key !== ref) throw new HttpError(409, '別のアプリの支払いです');
      await kv.put(`claim:${ref}`, sub.id, {expirationTtl: CLAIM_TTL});
      return {sub: sub.id};
    },
    /** アプリが、支払いのあとに取りに来る。まだなら pending */
    async claim(ref) {
      if (!REF.test(String(ref ?? ''))) throw new HttpError(400, '形が違います');
      const subId = await kv.get(`claim:${ref}`);
      if (!subId) return {pending: true};
      return issue(await ownedSub(subId, ref));
    },
    /** 毎月の更新：今の期間の終わりまでの証明を出し直す */
    async renew(subId, key) {
      return issue(await ownedSub(subId, key));
    },
    /** サブスクリプションの管理（解約・カードの変更）の画面の URL */
    async portal(subId, key) {
      const sub = await ownedSub(subId, key);
      const p = await stripe('POST', '/v1/billing_portal/sessions', {customer: sub.customer, return_url: returnUrl});
      return {url: p.url};
    }
  };
}
