// Microsoft Store 版を新しい版に更新する（docs/STORE.md「2 回目から」。ローカルの Claude Code のスキル store-update が使う）。
// 1. GitHub の Release のワークフローが作った Store 用の包み（Artifacts の daigaku-note-store）を、版を指定して取ってくる（gh）
// 2. Microsoft Store Developer CLI（msstore）で、前に出した提出を写した新しい提出を作り、包みを差し替えて審査に出す
// 秘密（Entra ID のアプリのシークレット）はここには持たない。msstore reconfigure で、その端末の msstore に入れておく。
//
// 使い方（リポジトリの一番上で）：
//   node scripts/store-publish.mjs --check            道具と設定を確かめるだけ
//   node scripts/store-publish.mjs                    package.json の版を出す
//   node scripts/store-publish.mjs --version 0.44.2   版を指定して出す
//   node scripts/store-publish.mjs --draft            提出を作って包みを入れるが、審査には出さない（パートナーセンターで直してから出す）
//   node scripts/store-publish.mjs --status           いまの提出の様子を見る
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const REPO = 'Peyangpiece/Daigaku-Note';
export const PRODUCT_ID = '9N3CK655VKP2'; // パートナーセンターの「パレットノート」（docs/STORE.md）
export const ARTIFACT = 'daigaku-note-store';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';

/** 包みのファイル名から版を読む（daigaku-note-0.44.2-store-x64.appx → 0.44.2） */
export const versionOf = (file) => /^daigaku-note-(\d+\.\d+\.\d+)-store-/.exec(path.basename(file))?.[1] ?? null;

function run(cmd, args, {quiet = false, allowFail = false} = {}) {
  const r = spawnSync(cmd, args, {encoding: 'utf8', shell: win, stdio: quiet ? 'pipe' : 'inherit'});
  if (r.error?.code === 'ENOENT')
    throw new Error(`${cmd} が見つかりません（docs/STORE.md「ローカルから更新する」の準備を見てください）`);
  if (r.status !== 0 && !allowFail)
    throw new Error(
      `${cmd} ${args.join(' ')} が失敗しました（${r.status}）${quiet ? `\n${r.stderr || r.stdout}` : ''}`
    );
  return r;
}
const ghJson = (endpoint) => JSON.parse(run('gh', ['api', endpoint], {quiet: true}).stdout);

/** 道具と設定を確かめる。足りないものを並べて返す */
export function check() {
  const problems = [];
  const gh = spawnSync('gh', ['--version'], {encoding: 'utf8', shell: win});
  if (gh.error || gh.status !== 0)
    problems.push('gh（GitHub CLI）が入っていません：https://cli.github.com/ から入れ、gh auth login でログインする');
  else if (spawnSync('gh', ['api', `repos/${REPO}`, '--jq', '.full_name'], {encoding: 'utf8', shell: win}).status !== 0)
    problems.push(`gh で ${REPO} を読めません：gh auth login でログインし直す`);
  // msstore info：いまの設定（テナント・販売者・クライアントの ID）を出す。入っていなければ起動できない
  const ms = spawnSync('msstore', ['info'], {encoding: 'utf8', shell: win});
  if (ms.error || /not (found|recognized)|見つかりません/i.test(`${ms.stderr}`))
    problems.push(
      'msstore（Microsoft Store Developer CLI）が入っていません：Mac は brew install microsoft/msstore-cli/msstore-cli、Windows は winget install "Microsoft Store Developer CLI"（どちらも .NET 9 のランタイムが要る）。そのあと msstore reconfigure でテナント・販売者・クライアントの ID とシークレットを入れる'
    );
  else if (ms.status !== 0)
    problems.push(
      `msstore の設定を読めません（msstore reconfigure で入れ直す）：${(ms.stderr || ms.stdout).trim().slice(0, 300)}`
    );
  return problems;
}

/** その版の包みがある Release の実行を、新しい順に探して取ってくる。戻り：取ってきた包みのパス */
export function download(version, dir) {
  const runs =
    ghJson(`repos/${REPO}/actions/workflows/release.yml/runs?status=success&per_page=30`).workflow_runs ?? [];
  for (const r of runs) {
    const arts = ghJson(`repos/${REPO}/actions/runs/${r.id}/artifacts`).artifacts ?? [];
    const art = arts.find((a) => a.name === ARTIFACT && !a.expired);
    if (!art) continue;
    const out = path.join(dir, String(r.id));
    run('gh', ['run', 'download', String(r.id), '-R', REPO, '-n', ARTIFACT, '-D', out], {quiet: true});
    const file = readdirSync(out).find((f) => /\.(appx|msix)$/i.test(f));
    if (!file) continue;
    const v = versionOf(file);
    if (v === version) return {file: path.join(out, file), runId: r.id, url: r.html_url};
    rmSync(out, {recursive: true, force: true});
    // 新しい順に見ているので、目当てより古い版に来たら、もうない
    if (v && cmpVersion(v, version) < 0) break;
  }
  throw new Error(
    `版 ${version} の Store 用の包み（Artifacts の ${ARTIFACT}）が見つかりません。その版の Release のワークフローが通っているか、90 日を過ぎていないかを確かめてください`
  );
}

export function cmpVersion(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function main(argv) {
  const has = (f) => argv.includes(f);
  const at = argv.indexOf('--version');
  const version = at >= 0 ? argv[at + 1] : JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`版の形が正しくありません：${version}`);
  const problems = check();
  if (has('--check')) {
    if (problems.length) {
      console.log(`足りないもの：\n- ${problems.join('\n- ')}`);
      process.exitCode = 1;
    } else console.log('準備はできています（gh と msstore を使えます）');
    return;
  }
  if (problems.length) throw new Error(`足りないもの：\n- ${problems.join('\n- ')}`);
  if (has('--status')) return void run('msstore', ['submission', 'status', PRODUCT_ID]);

  const dir = mkdtempSync(path.join(tmpdir(), 'palette-store-'));
  try {
    console.log(`版 ${version} の Store 用の包みを GitHub から取ってきます…`);
    const got = download(version, dir);
    console.log(`取ってきました：${path.basename(got.file)}（${got.url}）`);
    // msstore publish の -i は .msix・.msixupload を受ける。electron-builder の appx は中身が同じ形（AppX）なので、拡張子だけ .msix にして渡す
    let input = got.file;
    if (/\.appx$/i.test(input) && !has('--as-appx')) {
      input = input.replace(/\.appx$/i, '.msix');
      copyFileSync(got.file, input);
    }
    const args = ['publish', path.dirname(input), '-i', input, '-id', PRODUCT_ID];
    if (has('--draft')) args.push('-nc');
    console.log(
      has('--draft')
        ? '前に出した提出を写した新しい提出を作り、包みを入れます（審査には出しません）…'
        : '前に出した提出を写した新しい提出を作り、包みを入れて審査に出します…'
    );
    run('msstore', args);
    run('msstore', ['submission', 'status', PRODUCT_ID], {allowFail: true});
    console.log(
      has('--draft')
        ? 'パートナーセンターで提出を確かめ、「Submit for certification」を押してください'
        : '審査に出しました。結果はメールとパートナーセンターで知らされます（ふつう数時間〜3 営業日）'
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
