// 配布物に入る第三者のソフトウェアのライセンス一覧（THIRD-PARTY-NOTICES.md）を作る。
// 使い方：node scripts/third-party-notices.mjs（依存を変えたら実行してコミットする。tests/notices.test.js が漏れを見る）
// 対象：package-lock.json の本番の依存（dev でないもの）＋同梱するフォント・three の addons・Electron
import {readFileSync, writeFileSync, readdirSync, existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const pkgs = Object.entries(lock.packages)
  .filter(([k, v]) => k && !v.dev)
  .map(([k]) => k)
  .sort();

function licenseText(dir) {
  const f = readdirSync(dir).find((n) => /^(licen[cs]e|copying)(\.|$)/i.test(n));
  return f ? readFileSync(path.join(dir, f), 'utf8').trim() : null;
}

const parts = [];
parts.push(`# 第三者のソフトウェアのライセンス

パレットノートは、次のソフトウェア・フォントを含んで配布しています。それぞれの著作権とライセンスは各項のとおりです。
この一覧は \`scripts/third-party-notices.mjs\` が package-lock.json から作ります（依存を変えたら作り直す）。

## 実行環境

- **Electron**（MIT）と、その中の **Chromium**・**Node.js** ほか。これらのライセンス文はアプリに同梱の \`LICENSE.electron.txt\`・\`LICENSES.chromium.html\` にあります。
- **Noto Sans JP**・**Zen Maru Gothic**（SIL Open Font License 1.1）。ライセンス文は \`src/renderer/fonts/OFL-NotoSansJP.txt\`・\`OFL-ZenMaruGothic.txt\`。
- **three.js の addons**（MIT。three 本体と同じ。\`src/renderer/vendor/three-addons/LICENSE\`）。
- **IPA ゴシック**（IPA フォントライセンス v1.0）。公式の文房具の 3D モデル（\`src/renderer/assets/stationery/*.glb\`）の印字「大学ノート」は、この書体の字の形を立体にしたもの（フォントのファイルは含まない）。
- **Kiwi Maru**（SIL Open Font License 1.1。Copyright 2020 The Kiwi Maru Project Authors）。カタカナのロゴ「パレットノート」（\`brand/logo-ja*.svg\`・\`site/logo-ja.svg\` ほか）は、この書体の字の形を少し太らせて図形にしたもの（フォントのファイルは含まない）。ライセンス文は \`brand/OFL-KiwiMaru.txt\`。
- **Zen Maru Gothic** は、英字のロゴ「Palette Note」（\`brand/logo-en*.svg\` ほか）の字の形にも使っている（図形にしたもの。ライセンス文は上と同じ）。

## データ

- **大学・短期大学・高等専門学校の一覧**（\`src/shared/universities.js\`。初回のセットアップと設定で大学を名前で探すため）。出典：文部科学省「学校コード」（https://www.mext.go.jp/b_menu/toukei/mext_01087.html）の学校コード一覧を加工して作成（いまある本校の学校コード・学校名・学校種・都道府県だけを取り出した）。文部科学省ウェブサイト利用規約（政府標準利用規約〔第2.0版〕に準拠。https://www.mext.go.jp/b_menu/1351168.htm）に従って利用している。

## npm の依存
`);
for (const p of pkgs) {
  const dir = path.join(root, p);
  if (!existsSync(path.join(dir, 'package.json'))) continue;
  const meta = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const text = licenseText(dir);
  parts.push(`### ${meta.name} ${meta.version}

- ライセンス：${typeof meta.license === 'string' ? meta.license : (meta.license?.type ?? '（package.json に記載なし）')}
${meta.homepage ? `- ${meta.homepage}\n` : ''}
${text ? '```\n' + text + '\n```' : '（ライセンス文のファイルは同梱されていません。上のライセンス名を参照）'}
`);
}
writeFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), parts.join('\n'));
console.log(`THIRD-PARTY-NOTICES.md：${pkgs.length} パッケージ`);
