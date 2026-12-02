// 同じ Wi-Fi の端末どうしの呼び鈴（docs/SYNC.md §17）：行ごとの変更（relay.js）をドライブに置いたら、相手に「すぐ読んで」と知らせる。
// 中身はドライブで渡すまま（暗号化）。ここで送るのは、合言葉の鍵から作った呼び鈴の鍵（deriveKeys の ring）で作った印だけ。
// 印：HMAC-SHA256(ring, `${用途}|${端末}|${時刻}|${番号}`)。時刻は前後 2 分まで、同じ番号は 1 度だけ受ける。副作用なし
import {hmac} from '@noble/hashes/hmac.js';
import {sha256} from '@noble/hashes/sha2.js';

const te = new TextEncoder();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const RING_SKEW_MS = 2 * 60 * 1000;
/** 置き場所の知らせ（パソコンの LAN の入口。暗号化してドライブに置く名前） */
export const LAN_NAME = 'lan';

const mac = (key, purpose, dev, t, n) => hex(hmac(sha256, key, te.encode(`${purpose}|${dev}|${t}|${n}`)));

/** 呼び鈴を作る。purpose：'ring'（すぐ読んで）・'wait'（変わるまで待つ） */
export function signRing(key, {purpose = 'ring', dev, now = Date.now(), nonce = null} = {}) {
  const n = nonce ?? hex(globalThis.crypto.getRandomValues(new Uint8Array(12)));
  return {p: purpose, d: String(dev ?? ''), t: now, n, s: mac(key, purpose, String(dev ?? ''), now, n)};
}

/** 呼び鈴を確かめる。seen：使った番号を覚える Map（番号 → 時刻）。戻り：正しければ true */
export function verifyRing(key, msg, {purpose = 'ring', now = Date.now(), seen = new Map()} = {}) {
  if (!msg || msg.p !== purpose || typeof msg.n !== 'string' || typeof msg.s !== 'string') return false;
  if (!/^[0-9a-f]{24}$/.test(msg.n) || !/^[0-9a-f]{64}$/.test(msg.s)) return false;
  if (!Number.isFinite(msg.t) || Math.abs(now - msg.t) > RING_SKEW_MS) return false;
  if (seen.has(msg.n)) return false;
  const want = mac(key, purpose, String(msg.d ?? ''), msg.t, msg.n);
  // 長さの同じ 16 進の文字列を、途中で止めずに比べる
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ msg.s.charCodeAt(i);
  if (diff) return false;
  for (const [k, at] of seen) if (now - at > RING_SKEW_MS) seen.delete(k);
  seen.set(msg.n, now);
  return true;
}
