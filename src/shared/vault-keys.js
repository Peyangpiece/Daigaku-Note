// Google ドライブに置くものの鍵（docs/SYNC.md §3）。パソコン（main/cloud/keys.js）と iPad のアプリの両方で使う。副作用なし。
// 元の鍵（32 バイト）から、用途ごとの鍵を HMAC-SHA256 で作る。iPad の画面には node:crypto がないので @noble/hashes で計算する
import {hmac} from '@noble/hashes/hmac.js';
import {sha256} from '@noble/hashes/sha2.js';
import {VAULT_KEY_BYTES} from './vault.js';

const enc = new TextEncoder();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const checkMaster = (master) => {
  if (!(master instanceof Uint8Array) || master.length !== VAULT_KEY_BYTES) throw new Error('鍵が不正です');
};

/** 用途ごとの鍵：enc（中身を包む）・name（資料の名前を作る）・ring（同じ Wi-Fi の端末どうしの呼び鈴。docs/SYNC.md §17） */
export function deriveKeys(master) {
  checkMaster(master);
  const k = (label) => hmac(sha256, master, enc.encode(`palette-note/${label}`));
  return {enc: k('enc'), name: k('name'), ring: k('ring')};
}

/** 資料の置き場の名前：中身のハッシュを名前の鍵で HMAC したもの（同じ中身は 1 度だけ送る。Google から中身のハッシュは分からない） */
export const blobName = (nameKey, bytes) => `f-${hex(hmac(sha256, nameKey, sha256(bytes))).slice(0, 40)}`;

/** 鍵の指紋（画面に出して、パソコンと iPad で同じ鍵か確かめる。鍵そのものは分からない） */
export function fingerprint(master) {
  checkMaster(master);
  const h = sha256.create();
  h.update(master);
  h.update(enc.encode('palette-note/fingerprint'));
  return hex(h.digest()).slice(0, 8).toUpperCase();
}
