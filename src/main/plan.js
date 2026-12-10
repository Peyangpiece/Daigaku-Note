// 有料版のコードを確かめる（v0.34.0。docs/PLAN.md）。パソコンのアプリだけ（main.js が ctx.plan を作る。iPad のアプリは作らない）。
// コードは開発者が自分の Mac にある秘密鍵で署名したもの（scripts/plan-code.mjs）。アプリは公開鍵で署名を確かめるだけで、
// どこにも問い合わせない（サーバーがない）。秘密鍵はリポジトリに入れない。公開鍵がまだなければ、無料版の制限はかけない
import crypto from 'node:crypto';
import {
  CODE_PREFIX,
  LIMIT_MESSAGE,
  PAYLOAD_BYTES,
  SIGNATURE_BYTES,
  decodePayload,
  expiresAt,
  fromBase32,
  normalizeCode,
  planUsage,
  roomFor,
  toBase32,
  FREE_LIMITS
} from '../shared/plan.js';

/** 公開鍵（Ed25519 の 32 バイトを base64 で）。null のあいだは制限をかけない（鍵を作ってからここに入れる） */
export const PLAN_PUBLIC_KEY = null;

/** 有料版のコードを入れる・買う場所（Stripe の Payment Link）。null なら「買う」を出さない */
export const PLAN_BUY_URL = null;

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/** base64 の 32 バイトから公開鍵を作る。形が違えば null */
export function publicKeyFrom(base64) {
  if (!base64) return null;
  const raw = Buffer.from(base64, 'base64');
  if (raw.length !== 32) return null;
  return crypto.createPublicKey({key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki'});
}

/**
 * コードを読んで署名を確かめる。戻り：{ok: true, id, expiresAt: Date, expired} か {ok: false, message}
 * （期限切れでも署名が正しければ ok: true・expired: true。画面で「期限が切れています」と出すため）
 */
export function verifyCode(text, {publicKey, now = new Date()}) {
  const bytes = fromBase32(normalizeCode(text));
  if (!bytes || bytes.length !== PAYLOAD_BYTES + SIGNATURE_BYTES)
    return {ok: false, message: 'コードの形が違います。もう一度確かめてください'};
  const payload = bytes.subarray(0, PAYLOAD_BYTES);
  const sig = bytes.subarray(PAYLOAD_BYTES);
  const info = decodePayload(payload);
  let good = false;
  try {
    good = !!info && !!publicKey && crypto.verify(null, payload, publicKey, sig);
  } catch {
    good = false;
  }
  if (!good) return {ok: false, message: 'このコードは使えません。もう一度確かめてください'};
  const until = expiresAt(info.expDays);
  return {ok: true, id: info.id, expiresAt: until, expired: now.getTime() >= until.getTime()};
}

/** 画面に出すコード（後ろの 4 字だけ見せる） */
const maskCode = (code) => `${CODE_PREFIX}…${code.slice(-4)}`;

/**
 * プランの状態と制限。repo：設定（plan.code）と資料の数。publicKey：base64（既定は PLAN_PUBLIC_KEY）
 *   status()        → {enforced, paid, expiresAt, expired, code, usage, limits, buyUrl}
 *   redeem(text)    → コードを入れる（正しく期限内なら保存して status を返す。違えば例外）
 *   remove()        → コードを外す
 *   check(what)     → 'materials'・'notes' を 1 つ足せるか。足せなければ例外（LIMIT_MESSAGE）
 *   room(what)      → あといくつ足せるか（有料版・制限なしは Infinity）
 *   lmsAllowed()    → 大学の LMS からの自動の取り込みを使えるか
 */
export function createPlan({repo, publicKey = PLAN_PUBLIC_KEY, buyUrl = PLAN_BUY_URL, now = () => new Date()}) {
  const key = publicKeyFrom(publicKey);
  const enforced = !!key;
  const current = () => {
    const code = repo.getSetting('plan.code', null);
    if (!code || !enforced) return {code: null, verified: null};
    const v = verifyCode(code, {publicKey: key, now: now()});
    return {code, verified: v.ok ? v : null};
  };
  const status = () => {
    const {code, verified} = current();
    const paid = !enforced || (!!verified && !verified.expired);
    return {
      enforced,
      paid,
      code: code ? maskCode(code) : null,
      expiresAt: verified?.expiresAt?.toISOString() ?? null,
      expired: !!verified?.expired,
      usage: planUsage(repo.db),
      limits: {...FREE_LIMITS},
      buyUrl
    };
  };
  const room = (what) => {
    const s = status();
    return roomFor(s, s.usage, what);
  };
  return {
    status,
    room,
    redeem(text) {
      if (!enforced) throw new Error('この版では有料版のコードはまだ使えません');
      const v = verifyCode(text, {publicKey: key, now: now()});
      if (!v.ok) throw new Error(v.message);
      if (v.expired) throw new Error('このコードは期限が切れています');
      repo.setSetting('plan.code', toBase32(fromBase32(normalizeCode(text))));
      return status();
    },
    remove() {
      repo.setSetting('plan.code', null);
      return status();
    },
    check(what) {
      if (room(what) < 1) throw Object.assign(new Error(LIMIT_MESSAGE[what]), {code: 'plan-limit'});
    },
    lmsAllowed() {
      return status().paid;
    }
  };
}
