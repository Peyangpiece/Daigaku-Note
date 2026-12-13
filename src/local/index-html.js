// iPad のアプリの画面の入口（docs/SYNC.md §8・§15）。パソコンの画面の index.html を iPad の形に直し（padIndexHtml）、さらに：パソコンの窓口を動かすための import の対応（imports.js）・sql.js・大域の名前（env.js）を足す。
// 組み立て（ipad/build-www.mjs）が node で使う
import {createHash} from 'node:crypto';
import {localImports} from './imports.js';

/**
 * パソコンの画面の index.html → iPad の画面：画面の幅に合わせる・iPad の見た目（pad.css）を足す・
 * 暗号の部品を import の対応表に足す（CSP のハッシュも直す）・app.js の前に boot.js を読む（window.daigaku を作ってから app.js を読む）
 */
function padIndexHtml(raw) {
  // Windows で取り出したファイルは改行が CRLF（CSP のハッシュは LF の中身で書いてある）。LF にそろえる
  const html = raw.replace(/\r\n/g, '\n');
  const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  if (!map) throw new Error('index.html に import の対応表がありません');
  const json = JSON.parse(map[1]);
  json.imports['@noble/ciphers/'] = '/m/vendor/noble/';
  const body = `\n${JSON.stringify(json, null, 2)}\n`;
  const hash = (t) => `'sha256-${createHash('sha256').update(t).digest('base64')}'`;
  const old = hash(map[1]);
  if (!html.includes(old)) throw new Error('index.html の CSP に import の対応表のハッシュがありません');
  const app = '<script type="module" src="app.js"></script>';
  if (!html.includes(app)) throw new Error('index.html に app.js がありません');
  return html
    .replace(old, hash(body))
    .replace(map[0], `<script type="importmap">${body}</script>`)
    .replace(
      '<meta charset="utf-8" />',
      '<meta charset="utf-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />\n    <meta name="apple-mobile-web-app-capable" content="yes" />\n    <meta name="apple-mobile-web-app-title" content="パレットノート" />\n    <link rel="manifest" href="/m/app/manifest.webmanifest" />\n    <link rel="stylesheet" href="/m/p/pad/pad.css" />'
    )
    .replace(app, '<script type="module" src="/m/p/pad/boot.js"></script>');
}

export function localIndexHtml(raw) {
  const html = padIndexHtml(raw);
  const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  const json = JSON.parse(map[1]);
  Object.assign(json.imports, localImports('/m/p/'), {'@noble/ciphers/': '/m/p/node_modules/@noble/ciphers/'});
  const body = `\n${JSON.stringify(json, null, 2)}\n`;
  const hash = (t) => `'sha256-${createHash('sha256').update(t).digest('base64')}'`;
  const old = hash(map[1]);
  if (!html.includes(old)) throw new Error('index.html の CSP に import の対応表のハッシュがありません');
  const boot = '<script type="module" src="/m/p/pad/boot.js"></script>';
  if (!html.includes(boot)) throw new Error('index.html に boot.js がありません');
  return (
    html
      .replace(old, `${hash(body)} 'wasm-unsafe-eval'`) // sql.js（WebAssembly）を動かす
      // 同期のサーバー（docs/SYNC.md §18）と、Palette AI の Claude（API キーは本人のもの。v0.39.0）だけにつなぐ
      .replace(
        "connect-src 'self' blob:",
        "connect-src 'self' blob: https://api.daigakunote.com wss://api.daigakunote.com https://api.anthropic.com"
      )
      .replace(map[0], `<script type="importmap">${body}</script>`)
      // sql.js は大域の initSqlJs を作る古い形の部品。env.js（process・Buffer）は boot.js より先に
      .replace(
        boot,
        `<script src="/m/p/node_modules/sql.js/dist/sql-wasm-browser.js"></script>\n    <script type="module" src="/m/p/src/local/env.js"></script>\n    ${boot}`
      )
      .replace(/<link rel="manifest"[^>]*>\n?\s*/, '')
  );
}
