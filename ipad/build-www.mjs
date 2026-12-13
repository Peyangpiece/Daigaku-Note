// iPad アプリに入れる画面（www）を組み立てる：入口（src/index.html。すぐホームへ）・ドライブの部品（src/cloud）・パソコンと同じ画面と窓口（m/p）
import {cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const www = path.join(here, 'www');
rmSync(www, {recursive: true, force: true});
mkdirSync(www, {recursive: true});
cpSync(path.join(here, 'src'), www, {recursive: true});
// パソコンと同じ部品（暗号化・鍵・Google のクライアント ID）：src/shared の中継を本体に置き換える
const shared = path.join(here, '..', 'src', 'shared');
for (const f of ['vault.js', 'vault-keys.js', 'keyring.js']) cpSync(path.join(shared, f), path.join(www, 'shared', f));

// ---- パソコンなしで使う（docs/SYNC.md §8）：パソコンの画面と窓口を、パソコンと同じ画面（iPad）と同じ並び（/m/p/…）で入れる ----
const repo = path.join(here, '..');
const p = (...a) => path.join(www, 'm', 'p', ...a);
const skip = (src) => /\.(map|md|d\.ts)$/.test(src);
for (const dir of ['renderer', 'shared', 'main', 'local'])
  cpSync(path.join(repo, 'src', dir), p('src', dir), {
    recursive: true,
    filter: (src) => !skip(src) && !src.includes(`${path.sep}connectors${path.sep}recipes`)
  });
cpSync(path.join(repo, 'src', 'pad'), p('pad'), {recursive: true});
const nm = (rel, to = rel) =>
  cpSync(path.join(repo, 'node_modules', rel), p('node_modules', to), {recursive: true, filter: (src) => !skip(src)});
for (const rel of [
  'pdfjs-dist/legacy/build',
  'pdfjs-dist/cmaps',
  'pdfjs-dist/standard_fonts',
  'pdfjs-dist/wasm',
  'pdfjs-dist/iccs',
  'pdfjs-dist/package.json'
])
  nm(rel);
nm('three/build');
nm('pdf-lib/dist/pdf-lib.esm.js');
nm('sql.js/dist/sql-wasm-browser.js');
nm('sql.js/dist/sql-wasm-browser.wasm');
nm('@noble/ciphers');
// Claude の SDK（Palette AI。v0.39.0）：ブラウザで読める .mjs だけ
cpSync(path.join(repo, 'node_modules', '@anthropic-ai/sdk'), p('node_modules', '@anthropic-ai/sdk'), {
  recursive: true,
  filter: (src) => !/\.(map|ts|mts|js|cjs|md)$/.test(src) || src.endsWith('.mjs')
});
// SDK が読む OpenTelemetry（ESM 版）は、import の行き先に拡張子がない。ブラウザで読めるように .js（またはフォルダの index.js）を付ける
{
  const from = path.join(repo, 'node_modules', '@opentelemetry/api/build/esm');
  const to = p('node_modules', '@opentelemetry/api/build/esm');
  const walk = (dir) => {
    for (const ent of readdirSync(dir, {withFileTypes: true})) {
      const f = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(f);
      else if (f.endsWith('.js')) {
        const src = readFileSync(f, 'utf8').replace(
          /(from\s+|import\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\2/g,
          (m, pre, q, rel) => {
            if (/\.m?js$/.test(rel)) return m;
            const abs = path.resolve(path.dirname(f), rel);
            const fix = existsSync(`${abs}.js`) ? `${rel}.js` : `${rel}/index.js`;
            return `${pre}${q}${fix}${q}`;
          }
        );
        const out = path.join(to, path.relative(from, f));
        mkdirSync(path.dirname(out), {recursive: true});
        writeFileSync(out, src);
      }
    }
  };
  walk(from);
}
nm('@noble/hashes');
// パソコンと同じ画面の部品（bridge.js）が話す相手を、このアプリの中の窓口にする
mkdirSync(path.join(www, 'm', 'app'), {recursive: true});
writeFileSync(path.join(www, 'm', 'app', 'client.js'), "export * from '/m/p/src/local/client.js';\n");
// データベースの作り（マイグレーション）：iPad で新しく始めるときに当てる（HTTP では一覧を読めないので、まとめて 1 つにする）
const migDir = path.join(repo, 'src', 'main', 'db', 'migrations');
writeFileSync(
  p('src', 'local', 'migrations.json'),
  JSON.stringify(
    readdirSync(migDir)
      .filter((f) => /^\d{4}_.+\.sql$/.test(f))
      .sort()
      .map((name) => ({name, sql: readFileSync(path.join(migDir, name), 'utf8')}))
  )
);
// アプリの版（設定 → 情報 に出す。src/local/version.js を package.json の版で書き換える）
const {version} = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'));
writeFileSync(
  p('src', 'local', 'version.js'),
  `// 組み立て（ipad/build-www.mjs）が書いた版\nexport const VERSION = ${JSON.stringify(version)};\n`
);
const {localIndexHtml} = await import(pathToFileURL(path.join(repo, 'src', 'local', 'index-html.js')).href);
writeFileSync(
  p('src', 'renderer', 'index.html'),
  localIndexHtml(readFileSync(path.join(repo, 'src', 'renderer', 'index.html'), 'utf8'))
);
console.log(`www を作りました：${www}`);
