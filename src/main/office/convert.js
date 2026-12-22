// Office のファイル（.docx・.pptx・.xlsx）を、印刷できる HTML にする（v0.46.0。main/office-pdf.js が隠した窓で開き、
// このあと printToPDF で PDF にする）。この窓は App の機能（Node・IPC）を持たず、外への接続も止めてある（office-pdf.js）
// - .pptx：@jvmr/pptx-to-html（MIT）でスライドを 1 枚ずつ HTML に。スライドの大きさ（presentation.xml）を 1 ページに
// - .docx：docx-preview（Apache-2.0）。ページの大きさと余白は、文書の最初の区切りの設定を @page に写す（長い文章も各ページに余白）
// - .xlsx：shared/xlsx-table.js で表に。シートごとに A4 横、幅が入りきらなければ縮める
import JSZip from 'jszip';
import {pptxToHtml} from '../../../node_modules/@jvmr/pptx-to-html/dist/index.js';
import {renderAsync} from '../../../node_modules/docx-preview/dist/docx-preview.mjs';
import {inheritAll} from './pptx-inherit.js';
import {cellStyles, sharedStrings, sheetTable, tableHtml, workbookSheets} from '../../shared/xlsx-table.js';

const EMU_PER_PX = 9525; // 914400 EMU = 1 inch = 96 CSS px

const fromB64 = (b64) => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
};

const pageStyle = (css) => {
  const el = document.createElement('style');
  el.textContent = css;
  document.head.append(el);
};

/** 中の絵が読み終わるまで待つ（読めない絵は飛ばす） */
const imagesReady = () =>
  Promise.all(
    [...document.images].map((img) =>
      img.complete
        ? null
        : new Promise(
            (res) => img.addEventListener('load', res, {once: true}) || img.addEventListener('error', res, {once: true})
          )
    )
  );

async function renderPptx(buf) {
  const zip = await JSZip.loadAsync(buf);
  // 字の書式をレイアウト・マスターから受け継いだ形にしてから渡す（pptx-inherit.js）
  await inheritAll(zip);
  const fixed = await zip.generateAsync({type: 'arraybuffer'});
  const pres = (await zip.file('ppt/presentation.xml')?.async('string')) ?? '';
  const sz = /<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(pres);
  const w = Math.round((sz ? Number(sz[1]) : 12192000) / EMU_PER_PX);
  const h = Math.round((sz ? Number(sz[2]) : 6858000) / EMU_PER_PX);
  const slides = await pptxToHtml(fixed, {width: w, height: h, scaleToFit: true, letterbox: false});
  pageStyle(`@page { size: ${w}px ${h}px; margin: 0 }
    .slide-page { width: ${w}px; height: ${h}px; overflow: hidden; position: relative; break-after: page; }
    .slide-page:last-child { break-after: auto; }`);
  document.body.innerHTML = slides.map((s) => `<div class="slide-page">${s}</div>`).join('');
  return {pages: slides.length};
}

/** Symbol・Wingdings の私用の字 → ふつうの記号（CSS の content の \f0b7 の形と、字そのもの） */
const BULLETS = {
  f0b7: '•',
  f0a7: '▪',
  f0a8: '□',
  f0d8: '➢',
  f076: '❖',
  f0fc: '✓',
  f06e: '■',
  f0a1: '○',
  f0e8: '➔',
  f0d7: '►'
};
export function plainBullets(css) {
  return String(css)
    .replace(/\\(f0[0-9a-f]{2})\s?/gi, (m, h) => BULLETS[h.toLowerCase()] ?? m)
    .replace(/[\uf000-\uf0ff]/g, (c) => BULLETS[c.charCodeAt(0).toString(16)] ?? '•');
}

async function renderDocx(buf) {
  const body = document.createElement('div');
  const styles = document.createElement('div');
  document.body.append(styles, body);
  await renderAsync(buf, body, styles, {
    inWrapper: false,
    breakPages: true,
    ignoreLastRenderedPageBreak: true,
    renderHeaders: false,
    renderFooters: false,
    renderFootnotes: true,
    renderEndnotes: true,
    useBase64URL: true,
    experimental: true
  });
  // Word の箇条書きの記号は Symbol・Wingdings の字体の私用の字（U+F0B7 など）。その字体がないと出ないので、ふつうの記号にする
  for (const st of styles.querySelectorAll('style')) st.textContent = plainBullets(st.textContent);
  // 最初の区切り（section）の大きさと余白を、印刷のページにする。区切りの余白は消して、どのページにも @page の余白が付くように
  const first = body.querySelector('section');
  const cs = first ? getComputedStyle(first) : null;
  const size = cs ? `${cs.width} ${cs.minHeight !== 'auto' && cs.minHeight !== '0px' ? cs.minHeight : '1123px'}` : 'A4';
  const pad = cs ? `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}` : '20mm';
  // 区切りの幅（width）は文字の折り返しに要るので、余白を除いた幅にする
  pageStyle(`@page { size: ${size}; margin: ${pad} }
    html, body { margin: 0; background: #fff }
    section.docx { padding: 0 !important; min-height: 0 !important; box-shadow: none !important; margin: 0 !important;
      width: calc(${cs?.width ?? '210mm'} - ${cs?.paddingLeft ?? '0px'} - ${cs?.paddingRight ?? '0px'}) !important; }
    section.docx + section.docx { break-before: page; }`);
  return {pages: body.querySelectorAll('section').length};
}

async function renderXlsx(buf) {
  const zip = await JSZip.loadAsync(buf);
  const read = async (p) => (await zip.file(p)?.async('string')) ?? '';
  const strings = sharedStrings(await read('xl/sharedStrings.xml'));
  const styles = cellStyles(await read('xl/styles.xml'));
  const sheets = workbookSheets(await read('xl/workbook.xml'), await read('xl/_rels/workbook.xml.rels'));
  const parts = [];
  for (const s of sheets) {
    const table = sheetTable(await read(s.target), {strings, styles});
    if (table.maxRow < 0) continue; // 空のシート
    parts.push(tableHtml(s.name, table));
  }
  pageStyle(`@page { size: A4 landscape; margin: 10mm }
    html, body { margin: 0; background: #fff; font-family: "Hiragino Sans", "Yu Gothic", "Meiryo", sans-serif; font-size: 11px; }
    .sheet { break-after: page; }
    .sheet:last-child { break-after: auto; }
    .sheet h1 { font-size: 13px; margin: 0 0 6px; }
    table { border-collapse: collapse; table-layout: fixed; }
    td { border: 1px solid #c8c8c8; padding: 2px 4px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; vertical-align: bottom; }`);
  document.body.innerHTML = parts.join('') || '<p>空のブックです</p>';
  // 幅が A4 横（余白を除いて約 1047px）に入りきらない表は縮める（下限 0.35 倍）
  for (const t of document.querySelectorAll('table')) {
    const k = Math.max(0.35, Math.min(1, 1047 / Math.max(1, t.scrollWidth)));
    if (k < 1) t.style.zoom = String(k);
  }
  return {pages: parts.length};
}

/** office-pdf.js が呼ぶ：kind は 'pptx' | 'docx' | 'xlsx'、b64 はファイルの中身（base64） */
window.officeRender = async (kind, b64) => {
  const buf = fromB64(b64);
  const r = kind === 'pptx' ? await renderPptx(buf) : kind === 'docx' ? await renderDocx(buf) : await renderXlsx(buf);
  await document.fonts?.ready;
  await imagesReady();
  return r;
};
