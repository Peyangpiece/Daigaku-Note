// 大学を名前で探す（v0.43.0。docs/SPEC.md §6.14）：初回のセットアップと設定 → 基本 で、大学名を入れて一覧から選ぶ。
// 選んだ大学の学校コード（文部科学省）で、同じ大学の授業の候補・時間割の型を分ける（大学のサイトの URL では分けない）。副作用なし
import {UNIVERSITIES} from './universities.js';

export const KIND_LABEL = {F1: '大学', F2: '短期大学', G1: '高等専門学校'};
const KIND_ORDER = {F1: 0, F2: 1, G1: 2};

/** 文部科学省の学校コード（英字 1 字＋数字 12 字） */
export const validSchoolCode = (c) => typeof c === 'string' && /^[A-H]\d{12}$/.test(c);

// 旧字体・異体字を新字体にそろえる（「慶応」でも「慶應義塾大学」が見つかるように）
const VARIANT = {
  應: '応',
  學: '学',
  國: '国',
  澤: '沢',
  濱: '浜',
  邊: '辺',
  邉: '辺',
  齋: '斎',
  齊: '斉',
  髙: '高',
  﨑: '崎',
  嶋: '島',
  廣: '広',
  會: '会',
  德: '徳',
  實: '実',
  藝: '芸',
  醫: '医'
};
const VARIANT_RE = new RegExp(`[${Object.keys(VARIANT).join('')}]`, 'gu');

/** 比べるための形：全角・半角をそろえ、旧字体を新字体に、空白・中黒を詰める */
const norm = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .replace(VARIANT_RE, (c) => VARIANT[c])
    .replace(/[\s・･]/g, '')
    .toLowerCase();

const byCode = new Map(UNIVERSITIES.map((u) => [u[0], u]));
const indexed = UNIVERSITIES.map((u) => ({u, key: norm(u[1])}));

/** 学校コードから {code, name, kind, pref}。なければ null */
export function universityByCode(code) {
  const u = byCode.get(code);
  return u ? {code: u[0], name: u[1], kind: u[2], pref: u[3]} : null;
}

/** 名前がそのまま一覧にある大学（前の版で入れた大学名から学校コードを決めるため）。なければ null */
export function universityByName(name) {
  const k = norm(name);
  const hit = k ? indexed.find((x) => x.key === k) : null;
  return hit ? universityByCode(hit.u[0]) : null;
}

/**
 * 名前に q を含む大学。名前の頭が合うもの → 大学・短大・高専の順 → 名前の短いもの。
 * 「大学」を省いて入れても見つかる（例：「早稲田」）
 */
export function searchUniversities(q, max = 12) {
  const k = norm(q);
  if (!k) return [];
  return indexed
    .filter((x) => x.key.includes(k))
    .sort(
      (a, b) =>
        Number(!a.key.startsWith(k)) - Number(!b.key.startsWith(k)) ||
        KIND_ORDER[a.u[2]] - KIND_ORDER[b.u[2]] ||
        a.key.length - b.key.length ||
        a.key.localeCompare(b.key, 'ja')
    )
    .slice(0, max)
    .map((x) => universityByCode(x.u[0]));
}
