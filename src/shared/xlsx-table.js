// Excel（.xlsx）の表を読む（v0.46.0。Office のファイルを PDF にして書き込む：main/office/convert.js）。副作用なし。
// .xlsx は zip の中の XML。ここでは XML の文字列から、シートごとの表（セルの値・太字・塗り・結合・列の幅）を作る。
// 計算式はファイルに保存された結果の値（<v>）を出す（Excel は保存のときに結果も書く）。結果がない式は式をそのまま出す。
// DOMParser のない Node（テスト）でも動くよう、XML は正規表現で読む（.xlsx の XML は決まった形なので足りる）

const decode = (s) =>
  String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');

const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : null;
};

/** 「AB12」→ {col: 27, row: 11}（0 始まり） */
export function cellRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(String(ref ?? '').toUpperCase());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return {col: col - 1, row: Number(m[2]) - 1};
}

/** <t> をつないだ文字（ふりがな <rPh> は除く） */
function texts(xml) {
  const body = String(xml).replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)) out += decode(m[1] ?? '');
  return out;
}

/** sharedStrings.xml → 文字の一覧 */
export function sharedStrings(xml) {
  return [...String(xml ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));
}

/** 日付の書式か（組み込みの 14〜22・45〜47、または y・m・d・h・s を含む書式） */
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const isDateFormat = (code) => /[ymdhs]/i.test(String(code ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));

/** styles.xml → セルの書式（cellXfs の順）：{bold, italic, color, fill, date, align} */
export function cellStyles(xml) {
  const s = String(xml ?? '');
  const numFmts = new Map(
    [...s.matchAll(/<numFmt\b[^>]*\/?>/g)].map((m) => [Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode')])
  );
  const section = (name) => new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(s)?.[1] ?? '';
  const fonts = [...section('fonts').matchAll(/<font\b[^>]*>([\s\S]*?)<\/font>|<font\b[^>]*\/>/g)].map((m) => {
    const f = m[1] ?? '';
    return {
      bold: /<b(\s|\/|>)/.test(f) && !/<b val="(0|false)"/.test(f),
      italic: /<i(\s|\/|>)/.test(f),
      color: rgbOf(f, 'color')
    };
  });
  const fills = [...section('fills').matchAll(/<fill\b[^>]*>([\s\S]*?)<\/fill>/g)].map((m) =>
    /patternType="solid"/.test(m[1]) ? rgbOf(m[1], 'fgColor') : null
  );
  return [...section('cellXfs').matchAll(/<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g)].map((m) => {
    const tag = `<xf${m[1]}>`;
    const font = fonts[Number(attr(tag, 'fontId') ?? 0)] ?? {};
    const fmt = Number(attr(tag, 'numFmtId') ?? 0);
    return {
      bold: !!font.bold,
      italic: !!font.italic,
      color: font.color,
      fill: fills[Number(attr(tag, 'fillId') ?? 0)] ?? null,
      date: DATE_IDS.has(fmt) || (numFmts.has(fmt) && isDateFormat(numFmts.get(fmt))),
      align: /<alignment\b[^>]*horizontal="(left|center|right)"/.exec(m[2] ?? '')?.[1] ?? null
    };
  });
}

/** <color rgb="FFRRGGBB"/> → "#rrggbb"（テーマの色は分からないので null） */
function rgbOf(xml, tagName) {
  const m = new RegExp(`<${tagName}\\b[^>]*\\srgb="([0-9A-Fa-f]{6,8})"`).exec(xml);
  if (!m) return null;
  return `#${m[1].slice(-6).toLowerCase()}`;
}

/** Excel の日付の通し番号（1900 年方式）→「2026/12/22」（時刻があれば「 13:05」も） */
export function excelDate(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n)) return String(serial);
  const ms = Math.round((n - 25569) * 86400000); // 1970-01-01 = 25569
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, '0');
  const day = `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}`;
  const frac = n - Math.floor(n);
  return frac > 1e-9 ? `${day} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` : day;
}

/** 数を見やすく（整数はそのまま、小数は 10 桁までで末尾の 0 を落とす） */
const numText = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(10)));
};

/**
 * シートの XML → 表。{rows: [[{text, style, colSpan, rowSpan, hidden}]], widths: [px], maxCol, maxRow}。
 * strings は sharedStrings、styles は cellStyles。最大 maxRows 行・maxCols 列まで（大きすぎる表で止まらないように）
 */
export function sheetTable(xml, {strings = [], styles = [], maxRows = 2000, maxCols = 100} = {}) {
  const s = String(xml ?? '');
  const cells = new Map();
  let maxRow = -1,
    maxCol = -1;
  for (const m of s.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const tag = `<c${m[1]}>`;
    const ref = cellRef(attr(tag, 'r'));
    if (!ref || ref.row >= maxRows || ref.col >= maxCols) continue;
    const inner = m[2] ?? '';
    const type = attr(tag, 't');
    const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] || null; // 空の <v></v> は値なし
    const f = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(inner)?.[1];
    const style = styles[Number(attr(tag, 's') ?? 0)] ?? {};
    let text = '';
    if (type === 's') text = strings[Number(v)] ?? '';
    else if (type === 'inlineStr') text = texts(inner);
    else if (type === 'b') text = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
    else if (type === 'str' || type === 'e') text = decode(v ?? '');
    else if (v != null) text = style.date ? excelDate(v) : numText(decode(v));
    else if (f) text = `=${decode(f)}`; // 結果の値が保存されていない式
    if (!text && !style.fill) continue;
    cells.set(`${ref.row}:${ref.col}`, {text, style, number: type == null && v != null && !style.date});
    maxRow = Math.max(maxRow, ref.row);
    maxCol = Math.max(maxCol, ref.col);
  }
  // 結合したセル
  const merges = [...s.matchAll(/<mergeCell\b[^>]*\sref="([A-Z]+\d+):([A-Z]+\d+)"/g)]
    .map((m) => [cellRef(m[1]), cellRef(m[2])])
    .filter(([a, b]) => a && b && a.row < maxRows && a.col < maxCols);
  const covered = new Set();
  const spans = new Map();
  for (const [a, b] of merges) {
    spans.set(`${a.row}:${a.col}`, {rowSpan: b.row - a.row + 1, colSpan: b.col - a.col + 1});
    for (let r = a.row; r <= b.row; r++)
      for (let c = a.col; c <= b.col; c++) if (r !== a.row || c !== a.col) covered.add(`${r}:${c}`);
    maxRow = Math.max(maxRow, Math.min(b.row, maxRows - 1));
    maxCol = Math.max(maxCol, Math.min(b.col, maxCols - 1));
  }
  // 列の幅（文字数 → px。Excel の標準の 1 文字はおよそ 7px）
  const widths = Array.from({length: maxCol + 1}, () => 64);
  for (const m of s.matchAll(/<col\b[^>]*\/?>/g)) {
    const min = Number(attr(m[0], 'min')) - 1,
      max = Number(attr(m[0], 'max')) - 1,
      w = Number(attr(m[0], 'width'));
    if (!Number.isFinite(w)) continue;
    for (let c = Math.max(0, min); c <= Math.min(max, maxCol); c++)
      widths[c] = attr(m[0], 'hidden') === '1' ? 0 : Math.round(w * 7 + 5);
  }
  const rows = [];
  for (let r = 0; r <= maxRow; r++) {
    const row = [];
    for (let c = 0; c <= maxCol; c++) {
      const k = `${r}:${c}`;
      if (covered.has(k)) continue;
      const cell = cells.get(k) ?? {text: '', style: {}};
      row.push({...cell, col: c, ...(spans.get(k) ?? {})});
    }
    rows.push(row);
  }
  return {rows, widths, maxRow, maxCol};
}

/** workbook.xml と その rels → シートの一覧 [{name, target}]（隠したシートは除く） */
export function workbookSheets(workbookXml, relsXml) {
  const rels = new Map(
    [...String(relsXml ?? '').matchAll(/<Relationship\b[^>]*\/?>/g)].map((m) => [
      attr(m[0], 'Id'),
      attr(m[0], 'Target')
    ])
  );
  return [...String(workbookXml ?? '').matchAll(/<sheet\b[^>]*\/?>/g)]
    .filter((m) => !/state="(hidden|veryHidden)"/.test(m[0]))
    .map((m) => {
      const target = rels.get(attr(m[0], 'r:id')) ?? '';
      return {
        name: attr(m[0], 'name') ?? '',
        target: target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
      };
    })
    .filter((x) => x.target !== 'xl/');
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);

/** 表 → HTML（印刷用。シートの名前の見出しと表） */
export function tableHtml(name, {rows, widths}) {
  const cols = widths.map((w) => `<col style="width:${w}px">`).join('');
  const body = rows
    .map(
      (row) =>
        `<tr>${row
          .map((c) => {
            const st = [
              c.style?.bold ? 'font-weight:700' : '',
              c.style?.italic ? 'font-style:italic' : '',
              c.style?.color ? `color:${c.style.color}` : '',
              c.style?.fill ? `background:${c.style.fill}` : '',
              `text-align:${c.style?.align ?? (c.number ? 'right' : 'left')}`
            ]
              .filter(Boolean)
              .join(';');
            const span = `${c.colSpan > 1 ? ` colspan="${c.colSpan}"` : ''}${c.rowSpan > 1 ? ` rowspan="${c.rowSpan}"` : ''}`;
            return `<td${span} style="${st}">${esc(c.text)}</td>`;
          })
          .join('')}</tr>`
    )
    .join('');
  return `<section class="sheet"><h1>${esc(name)}</h1><table><colgroup>${cols}</colgroup><tbody>${body}</tbody></table></section>`;
}
