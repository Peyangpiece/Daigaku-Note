// App Store のサブスクリプション（ライト。docs/PLAN.md「ライト」）を Apple に確かめる（App Store Server API の
// Get All Subscription Statuses）。アプリから届くのは取引の番号だけで、期限・解約・返金は Apple の答えだけを信じる。
// 秘密（wrangler secret）：APPLE_KEY（App 内課金のキー。.p8 の中身）・APPLE_KEY_ID・APPLE_ISSUER_ID。1 つでもなければ使わない
import {LITE_PRODUCT} from '../../../src/shared/lite.js';

export const BUNDLE_ID = 'jp.daigakunote.ipad';
const PRODUCTION = 'https://api.storekit.apple.com';
const SANDBOX = 'https://api.storekit-sandbox.apple.com';

const te = new TextEncoder();
const b64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const jsonB64 = (v) => b64url(te.encode(JSON.stringify(v)));

/** Apple が署名した中身（JWS）を読む。Apple のサーバーから TLS で直接受け取ったものだけに使うので、署名は確かめない */
export function readJws(jws) {
  const part = String(jws ?? '').split('.')[1];
  if (!part) return null;
  const bytes = Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** Apple の答え（StatusResponse）から、ライトのサブスクリプションを選ぶ。なければ null */
export function pickLite(body) {
  const out = [];
  for (const item of (body?.data ?? []).flatMap((g) => g.lastTransactions ?? [])) {
    const t = readJws(item.signedTransactionInfo);
    const r = readJws(item.signedRenewalInfo);
    if (t?.productId !== LITE_PRODUCT || (t.bundleId && t.bundleId !== BUNDLE_ID)) continue;
    // 1：有効、4：支払いのやり直し中の猶予。2：期限切れ、3：やり直し中（猶予なし）、5：返金・取り消し
    const active = item.status === 1 || item.status === 4;
    const until = item.status === 4 ? (r?.gracePeriodExpiresDate ?? t.expiresDate) : t.expiresDate;
    out.push({
      original: String(item.originalTransactionId ?? t.originalTransactionId),
      active,
      until: Number(until ?? 0),
      willRenew: active && r?.autoRenewStatus === 1,
      // 申し込んだアカウント（liteToken）。取引か、次の更新のどちらかに付いている
      tokens: [t.appAccountToken, r?.appAccountToken].filter(Boolean).map((x) => String(x).toLowerCase())
    });
  }
  return out.sort((a, b) => Number(b.active) - Number(a.active) || b.until - a.until)[0] ?? null;
}

/** Apple に聞く口を作る。秘密がそろっていなければ null（ライトを売らない） */
export function createAppStore({
  key,
  keyId,
  issuerId,
  fetch = (...a) => globalThis.fetch(...a),
  now = () => Date.now()
}) {
  if (!key || !keyId || !issuerId) return null;
  let signKey = null;
  async function jwt() {
    signKey ??= await crypto.subtle.importKey(
      'pkcs8',
      Uint8Array.from(atob(key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0)),
      {name: 'ECDSA', namedCurve: 'P-256'},
      false,
      ['sign']
    );
    const iat = Math.floor(now() / 1000);
    const head = jsonB64({alg: 'ES256', kid: keyId, typ: 'JWT'});
    const body = jsonB64({iss: issuerId, iat, exp: iat + 600, aud: 'appstoreconnect-v1', bid: BUNDLE_ID});
    const sig = await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, signKey, te.encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
  }
  const ask = async (base, id) =>
    fetch(`${base}/inApps/v1/subscriptions/${encodeURIComponent(id)}`, {
      headers: {Authorization: `Bearer ${await jwt()}`}
    });

  return {
    /**
     * 取引の番号から、ライトのいまの様子を聞く。戻り：{original, active, until, willRenew, tokens} か null（そんな取引はない）。
     * 本番になければ試し用（Sandbox）に聞く：TestFlight と App Review の購入は Sandbox で行われる。
     * アプリが初めて公開される前は、本番が 401 を返すことがあるので、そのときも Sandbox に聞く
     */
    async subscription(id) {
      let r = await ask(PRODUCTION, id);
      const first = r.status;
      if (first === 404 || first === 401) r = await ask(SANDBOX, id);
      if (r.ok) return pickLite(await r.json());
      if (first === 404 && (r.status === 404 || r.status === 400)) return null;
      throw new Error(`app store ${first}/${r.status}`);
    }
  };
}
