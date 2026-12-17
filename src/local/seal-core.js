// 包んで base64 にする（seal-worker.js が別のスレッドで使う。v0.43.4）。形は shared/vault.js の sealBlob と同じ
// （'PNV1'＋使い捨ての番号 24 バイト＋XChaCha20-Poly1305 の暗号文。付随データに置き場の名前）。同じ形かは tests/local-seal.test.js で確かめる。
// worker では import の対応表が効かないので、暗号の部品（aead）は呼ぶ側が渡す。副作用なし（乱数だけ使う）

const MAGIC = 'PNV1';
const NONCE = 24;
const HEAD = 4 + NONCE;
const enc = new TextEncoder();

/** 包む（aead：@noble/ciphers の xchacha20poly1305） */
export function sealWith(aead, key, bytes, name) {
  if (!(key instanceof Uint8Array) || key.length !== 32) throw new Error('鍵が不正です');
  if (!(bytes instanceof Uint8Array)) throw new Error('中身が不正です');
  const nonce = new Uint8Array(NONCE);
  globalThis.crypto.getRandomValues(nonce);
  const ct = aead(key, nonce, enc.encode(String(name))).encrypt(bytes);
  const out = new Uint8Array(HEAD + ct.length);
  out.set(enc.encode(MAGIC), 0);
  out.set(nonce, 4);
  out.set(ct, HEAD);
  return out;
}

/** base64（ipad/src/cloud/native.js の toB64 と同じ） */
export function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
