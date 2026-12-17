// 大学の一覧（src/shared/universities.js）を、文部科学省の「学校コード一覧」（大学・短期大学・高等専門学校の CSV）から作る。
// 出典：文部科学省 学校コード（https://www.mext.go.jp/b_menu/toukei/mext_01087.html）。政府標準利用規約に従い出典を書く（THIRD-PARTY-NOTICES.md）。
// 使い方：node scripts/universities.mjs <ダウンロードした CSV> <時点 例 2026-05-01>
// 入れるのは、いまある本校（本分校が「本」・廃止年月日が空）の 大学（F1）・短期大学（F2）・高等専門学校（G1）
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const [file, asOf] = process.argv.slice(2);
if (!file || !/^\d{4}-\d{2}-\d{2}$/.test(asOf ?? '')) {
  console.error('使い方：node scripts/universities.mjs <CSV> <時点 YYYY-MM-DD>');
  process.exit(1);
}

/** 引用符・改行入りの CSV を読む */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') ((cell += '"'), i++);
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') (row.push(cell), (cell = ''));
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      (row.push(cell), rows.push(row), (row = []), (cell = ''));
    } else cell += c;
  }
  if (cell || row.length) (row.push(cell), rows.push(row));
  return rows;
}

const rows = parseCsv(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const head = rows.findIndex((r) => r[0] === '学校コード');
if (head < 0) throw new Error('見出しの行（学校コード）が見つかりません');
const KIND = {F1: '大学', F2: '短大', G1: '高専'};
const list = rows
  .slice(head + 1)
  .filter((r) => /^[A-H]\d{12}$/.test(r[0]))
  .filter((r) => KIND[r[1].slice(0, 2)] && r[4].startsWith('1') && !r[9])
  .map((r) => [r[0], r[5].trim(), r[1].slice(0, 2), r[2].replace(/^\d+\((.+)\)$/, '$1')]);
const names = new Set(list.map((u) => u[1]));
if (names.size !== list.length) throw new Error('同じ名前の学校があります');

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'shared', 'universities.js');
writeFileSync(
  out,
  `// 大学・短期大学・高等専門学校の一覧（scripts/universities.mjs が作る。手で直さない）。
// 出典：文部科学省「学校コード一覧」（${asOf} 時点。https://www.mext.go.jp/b_menu/toukei/mext_01087.html）を加工して作成
// [学校コード, 学校名, 学校種（F1 大学・F2 短大・G1 高専）, 都道府県]
export const UNIVERSITIES_AS_OF = '${asOf}';
export const UNIVERSITIES = ${JSON.stringify(list)};
`
);
console.log(`${list.length} 校を ${path.relative(process.cwd(), out)} に書きました`);
