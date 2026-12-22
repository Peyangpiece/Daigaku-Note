// Office のファイルを PDF にする（v0.46.0）：表の読み取り（shared/xlsx-table.js）・名前（shared/office.js）・変える窓の安全（office/convert.html）
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isOffice, isOldOffice, officeKind, pdfNameOf} from '../src/shared/office.js';
import {
  cellRef,
  cellStyles,
  excelDate,
  sharedStrings,
  sheetTable,
  tableHtml,
  workbookSheets
} from '../src/shared/xlsx-table.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('種類と名前：新しい形式だけ PDF にでき、名前は拡張子を .pdf に', () => {
  assert.equal(officeKind('第5回.PPTX'), 'pptx');
  assert.equal(officeKind('レポート.docx'), 'docx');
  assert.equal(officeKind('成績.xlsx'), 'xlsx');
  assert.equal(officeKind('古い.ppt'), null);
  assert.equal(officeKind('資料.pdf'), null);
  assert.equal(isOldOffice('古い.ppt'), true);
  assert.equal(isOffice('古い.xls'), true);
  assert.equal(pdfNameOf('第5回 時間割引.pptx'), '第5回 時間割引.pdf');
  assert.equal(pdfNameOf('.docx'), '資料.pdf');
});

test('セルの番地：A1・Z9・AB12', () => {
  assert.deepEqual(cellRef('A1'), {col: 0, row: 0});
  assert.deepEqual(cellRef('Z9'), {col: 25, row: 8});
  assert.deepEqual(cellRef('AB12'), {col: 27, row: 11});
  assert.equal(cellRef('1A'), null);
});

test('表：共有の文字・数・真偽・日付・式・結合・列の幅・太字と塗り', () => {
  const strings = sharedStrings(
    '<sst><si><t>氏名</t></si><si><r><t>学生</t></r><r><t xml:space="preserve"> 1</t></r></si><si><t>A&amp;B</t><rPh><t>ふりがな</t></rPh></si></sst>'
  );
  assert.deepEqual(strings, ['氏名', '学生 1', 'A&B']);
  const styles = cellStyles(`<styleSheet>
    <numFmts><numFmt numFmtId="164" formatCode="yyyy/m/d"/></numFmts>
    <fonts><font><sz val="11"/></font><font><b/><color rgb="FFFF0000"/></font></fonts>
    <fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEEFF"/></patternFill></fill></fills>
    <cellXfs><xf numFmtId="0" fontId="0" fillId="0"/><xf numFmtId="0" fontId="1" fillId="2"><alignment horizontal="center"/></xf><xf numFmtId="164" fontId="0" fillId="0"/><xf numFmtId="14" fontId="0" fillId="0"/></cellXfs>
  </styleSheet>`);
  assert.deepEqual(styles[1], {
    bold: true,
    italic: false,
    color: '#ff0000',
    fill: '#ddeeff',
    date: false,
    align: 'center'
  });
  assert.equal(styles[2].date, true);
  assert.equal(styles[3].date, true);
  const sheet = `<worksheet><cols><col min="2" max="2" width="18" customWidth="1"/></cols><sheetData>
    <row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>メモ</t></is></c></row>
    <row r="2"><c r="A2"><v>89.5</v></c><c r="B2" t="b"><v>1</v></c><c r="C2"><f>A2*2</f><v>179</v></c><c r="D2" s="2"><v>46378</v></c></row>
    <row r="3"><c r="A3"><f>SUM(A1:A2)</f><v></v></c><c r="B3" t="str"><v>文字の結果</v></c><c r="C3" t="e"><v>#DIV/0!</v></c></row>
  </sheetData><mergeCells count="1"><mergeCell ref="D1:E1"/></mergeCells></worksheet>`;
  const t = sheetTable(sheet, {strings, styles});
  assert.equal(t.maxRow, 2);
  assert.equal(t.maxCol, 4);
  const text = t.rows.map((r) => r.map((c) => c.text));
  assert.deepEqual(text[0], ['氏名', '学生 1', '', 'メモ']); // E1 は D1 に結合されて消える
  assert.deepEqual(text[1], ['89.5', 'TRUE', '179', '2026/12/22', '']);
  assert.deepEqual(text[2], ['=SUM(A1:A2)', '文字の結果', '#DIV/0!', '', '']);
  assert.equal(t.rows[0][3].colSpan, 2);
  assert.equal(t.widths[1], 131); // 18 文字 × 7 + 5
  assert.equal(t.rows[0][0].style.bold, true);
  assert.equal(t.rows[1][0].number, true);
  const html = tableHtml('成績<1>', t);
  assert.match(html, /<h1>成績&lt;1&gt;<\/h1>/);
  assert.match(html, /colspan="2"/);
  assert.match(html, /font-weight:700/);
  assert.match(html, /text-align:right/);
});

test('表：大きすぎる表は行と列の上限で切る', () => {
  const rows = Array.from(
    {length: 30},
    (_, r) => `<row r="${r + 1}"><c r="A${r + 1}"><v>${r}</v></c><c r="Z${r + 1}"><v>1</v></c></row>`
  );
  const t = sheetTable(`<sheetData>${rows.join('')}</sheetData>`, {maxRows: 10, maxCols: 5});
  assert.equal(t.rows.length, 10);
  assert.equal(t.maxCol, 0);
});

test('日付：Excel の通し番号を年月日に（時刻があれば時刻も）', () => {
  assert.equal(excelDate(46378), '2026/12/22');
  assert.equal(excelDate(46378.5), '2026/12/22 12:00');
  assert.equal(excelDate('x'), 'x');
});

test('ブック：シートの名前と場所（隠したシートは除く）', () => {
  const sheets = workbookSheets(
    '<workbook><sheets><sheet name="成績" sheetId="1" r:id="rId1"/><sheet name="隠し" sheetId="2" state="hidden" r:id="rId2"/><sheet name="出席" sheetId="3" r:id="rId3"/></sheets></workbook>',
    '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="/xl/worksheets/sheet3.xml"/></Relationships>'
  );
  assert.deepEqual(sheets, [
    {name: '成績', target: 'xl/worksheets/sheet1.xml'},
    {name: '出席', target: 'xl/worksheets/sheet3.xml'}
  ]);
});

test('変える窓の安全：外へつながず、import map の中身が CSP の SHA-256 と合う', () => {
  const html = readFileSync(path.join(ROOT, 'src', 'main', 'office', 'convert.html'), 'utf8');
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)[1];
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /https?:|\*/);
  const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1];
  const hash = createHash('sha256').update(map).digest('base64');
  assert.ok(csp.includes(`'sha256-${hash}'`), 'import map を変えたら CSP の SHA-256 も直す');
  const src = readFileSync(path.join(ROOT, 'src', 'main', 'office-pdf.js'), 'utf8');
  assert.match(src, /sandbox: true/);
  assert.match(src, /nodeIntegration: false/);
  assert.match(src, /onBeforeRequest/);
});
