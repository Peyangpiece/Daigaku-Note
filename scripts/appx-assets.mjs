// Microsoft Store の版（MSIX）のタイルの絵を作る（docs/STORE.md）。electron-builder は build/appx の絵を使う
// （無ければ electron-builder の絵になる）。元は Windows のアイコンと同じ brand/source/icon-win.svg・小さい表示用の icon-small.svg。
// 地は透明（Windows がタイルの色を敷く）。中くらい・横長のタイルは、Microsoft の案内に合わせて絵を短い辺の 2/3 ほどにする。
// 使い方：node scripts/appx-assets.mjs（Playwright の Chromium で描く。PW_CHROMIUM で場所を指せる）
import {createRequire} from 'node:module';
import {mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const {chromium} = require('playwright');

// [ファイル名, 幅, 高さ, 元の絵, 絵の大きさ（px）]
export const ASSETS = [
  ['StoreLogo.png', 50, 50, 'icon-small.svg', 50],
  ['Square44x44Logo.png', 44, 44, 'icon-small.svg', 44],
  ['Square150x150Logo.png', 150, 150, 'icon-win.svg', 100],
  ['Wide310x150Logo.png', 310, 150, 'icon-win.svg', 100]
];

const out = path.join(root, 'build', 'appx');
mkdirSync(out, {recursive: true});
const browser = await chromium.launch(process.env.PW_CHROMIUM ? {executablePath: process.env.PW_CHROMIUM} : {});
try {
  for (const [name, w, h, src, size] of ASSETS) {
    const page = await browser.newPage({viewport: {width: w, height: h}, deviceScaleFactor: 1});
    const svg = readFileSync(path.join(root, 'brand', 'source', src), 'utf8').replace(
      '<svg ',
      `<svg width="${size}" height="${size}" `
    );
    await page.setContent(
      `<html><body style="margin:0;width:${w}px;height:${h}px;display:flex;align-items:center;justify-content:center;background:transparent">${svg}</body></html>`
    );
    await page.screenshot({path: path.join(out, name), omitBackground: true});
    await page.close();
    console.log(`${name} ${w}×${h}`);
  }
} finally {
  await browser.close();
}
