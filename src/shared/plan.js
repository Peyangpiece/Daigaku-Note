// 無料版と有料版（v0.34.0。docs/PLAN.md）。パソコンのアプリだけ（iPad のアプリには制限がない）。
// 無料版：入れた資料は 3 つまで・ノートは 3 つまで・大学の LMS からの自動の取り込みはなし。
// すでに多く持っている人は、持っているものはそのまま使える（新しく増やすときだけ止める）。
// 有料版：開発者が出したコード（期限付き。main/plan.js が確かめる）を入れているあいだ。副作用なし

/** 招待コードの公開鍵（Ed25519 の 32 バイトを base64 で） */
export const PLAN_PUBLIC_KEY = 'JrnrmUfBsC9/Dt+/hCS6OZjbdE1xI/nn7ByEGqg727Y=';
/** サーバー（server/plan-worker）が出す証明の公開鍵 */
export const PLAN_SERVER_PUBLIC_KEY = 'F12BOOfPbcrQI5REX3rO5+nUCwerucMnNGEqhnIYkEQ=';

/** 無料版で持てる数 */
export const FREE_LIMITS = Object.freeze({materials: 3, notes: 3});

/** 数えない資料：書き出した PDF（元の資料の写し）。ノートは別に数える */
const NOT_MATERIAL = ['note', 'export'];
/** 数えない状態：消した・ゴミ箱へ入れた・置き換えた */
const GONE = ['removed', 'trashed', 'replaced'];

/** 持っている数：{materials, notes} */
export function planUsage(db) {
  const gone = GONE.map(() => '?').join(', ');
  const count = (where, ...args) =>
    db.prepare(`SELECT COUNT(*) n FROM material WHERE status NOT IN (${gone}) AND ${where}`).get(...GONE, ...args).n;
  return {
    materials: count(`source NOT IN (${NOT_MATERIAL.map(() => '?').join(', ')})`, ...NOT_MATERIAL),
    notes: count("source = 'note'")
  };
}

/** 無料版でいくつ足せるか（what：'materials'・'notes'）。有料版は Infinity */
export function roomFor(status, usage, what) {
  if (status?.paid) return Infinity;
  return Math.max(0, FREE_LIMITS[what] - (usage?.[what] ?? 0));
}

/** 止めたときの言葉 */
export const LIMIT_MESSAGE = {
  materials: `無料版で入れられる資料は ${FREE_LIMITS.materials} つまでです。もっと入れるには有料版にしてください（設定 → 情報 →「プラン」）`,
  notes: `無料版で作れるノートは ${FREE_LIMITS.notes} つまでです。もっと作るには有料版にしてください（設定 → 情報 →「プラン」）`,
  lms: '大学の LMS から資料を自動で集めるのは有料版の機能です（設定 → 情報 →「プラン」）'
};

/** 有料版のコードの形：「PN1-」のあとに base32（数字と大文字。紛らわしい字は使わない）。空白・ハイフン・小文字は読み替える */
export const CODE_PREFIX = 'PN1-';
const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // I・O・0・1 を除いた 32 字

export function toBase32(bytes) {
  let out = '',
    bits = 0,
    acc = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

/** base32 から。読めない字があれば null */
export function fromBase32(text) {
  const out = [];
  let bits = 0,
    acc = 0;
  for (const ch of text) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
    }
    acc &= (1 << bits) - 1;
  }
  return Uint8Array.from(out);
}

/** 入れた文字をコードの形にそろえる（前後の空白・途中の空白とハイフン・小文字。PN1- は付けても付けなくても） */
export function normalizeCode(text) {
  let s = String(text ?? '')
    .toUpperCase()
    .replace(/[\s　]+/g, '');
  s = s.replace(/[-‐-―ー－]/g, '');
  // 「PN1」は付けても付けなくても（中身は版の 1 バイト目が 0 なので、必ず A から始まり、PN1 とは紛れない）
  const head = CODE_PREFIX.replace('-', '');
  return s.startsWith(head) ? s.slice(head.length) : s;
}

/** コードの中身（署名する部分）：版 1 バイト・番号 4 バイト・期限（1970-01-01 からの日数）4 バイト */
export const PAYLOAD_BYTES = 9;
export const SIGNATURE_BYTES = 64;

export function encodePayload({id, expDays}) {
  const b = new Uint8Array(PAYLOAD_BYTES);
  const v = new DataView(b.buffer);
  v.setUint8(0, 1);
  v.setUint32(1, id >>> 0);
  v.setUint32(5, expDays >>> 0);
  return b;
}

export function decodePayload(b) {
  if (!b || b.length !== PAYLOAD_BYTES) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint8(0) !== 1) return null;
  return {id: v.getUint32(1), expDays: v.getUint32(5)};
}

/** 期限の日（その日の終わりまで使える。日本時間で数えず、UTC の日の終わり） */
export const expiresAt = (expDays) => new Date((expDays + 1) * 86_400_000);
