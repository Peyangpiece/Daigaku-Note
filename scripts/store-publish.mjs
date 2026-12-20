// Microsoft Store 版を新しい版に更新する（docs/STORE.md「ローカルから更新する」。ローカルの Claude Code のスキル store-update が使う）。
// ふだんは --fetch で包みを取ってくるところまでを使い、提出はパートナーセンターの画面で行う（gh だけでよい。msstore は要らない）。
// 1. GitHub の Release のワークフローが作った Store 用の包み（Artifacts の daigaku-note-store）を、版を指定して取ってくる（gh）
// 2. （--fetch のときはしない）Microsoft Store Developer CLI（msstore）で、前に出した提出を写した新しい提出を作り、包みを差し替えて審査に出す
// 秘密（Entra ID のアプリのシークレット）はここには持たない。msstore reconfigure で、その端末の msstore に入れておく。
//
// 使い方（リポジトリの一番上で）：
//   node scripts/store-publish.mjs --fetch            package.json の版の包みを「ダウンロード」に取ってくる（提出はしない。--version も使える）
//   node scripts/store-publish.mjs --check            msstore で出すための道具と設定を確かめるだけ
//   node scripts/store-publish.mjs                    package.json の版を出す
//   node scripts/store-publish.mjs --version 0.44.2   版を指定して出す
//   node scripts/store-publish.mjs --draft            提出を作って包みを入れるが、審査には出さない（パートナーセンターで直してから出す）
//   node scripts/store-publish.mjs --status           いまの提出の様子を見る
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  writeSync
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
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

/** gh が入っていて、リポジトリを読めるか。足りないものを並べて返す */
function checkGh() {
  const problems = [];
  const gh = spawnSync('gh', ['--version'], {encoding: 'utf8', shell: win});
  if (gh.error || gh.status !== 0)
    problems.push('gh（GitHub CLI）が入っていません：https://cli.github.com/ から入れ、gh auth login でログインする');
  else if (spawnSync('gh', ['api', `repos/${REPO}`, '--jq', '.full_name'], {encoding: 'utf8', shell: win}).status !== 0)
    problems.push(`gh で ${REPO} を読めません：gh auth login でログインし直す`);
  return problems;
}

/** msstore で出すための道具と設定を確かめる。足りないものを並べて返す */
export function check() {
  const problems = checkGh();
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

/** size バイトを n 個に分けた範囲（両端を含む）。Range のヘッダーに使う */
export function ranges(size, n) {
  return Array.from({length: n}, (_, i) => [Math.floor((i * size) / n), Math.floor(((i + 1) * size) / n) - 1]);
}

/**
 * Artifacts の zip を 4 つに分けて取ってくる（200 MB 以上あり、1 本で取ると途中で切れることがある。切れたら続きから取り直す）。
 * 取り先の URL（期限つきの署名が入る）とトークンは、画面にもエラーにも出さない
 */
async function downloadZip(art, file) {
  const token = run('gh', ['auth', 'token'], {quiet: true}).stdout.trim();
  const signedUrl = async () => {
    const r = await fetch(`https://api.github.com/repos/${REPO}/actions/artifacts/${art.id}/zip`, {
      headers: {authorization: `Bearer ${token}`, 'user-agent': 'store-publish'},
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000)
    });
    const url = r.headers.get('location');
    if (!url) throw new Error(`取り先が分かりません（HTTP ${r.status}）`);
    return url;
  };
  const fd = openSync(file, 'w');
  const part = async ([start, end]) => {
    let pos = start;
    let idle = 0; // 続けて 1 バイトも進まなかった回数
    while (pos <= end) {
      const before = pos;
      let why = '';
      const stop = new AbortController();
      let timer = setTimeout(() => stop.abort(), 30_000);
      try {
        const r = await fetch(await signedUrl(), {headers: {range: `bytes=${pos}-${end}`}, signal: stop.signal});
        if (r.status !== 206) throw new Error(`HTTP ${r.status}`);
        for await (const chunk of r.body) {
          clearTimeout(timer);
          timer = setTimeout(() => stop.abort(), 30_000); // 30 秒何も来なければ切って続きから
          writeSync(fd, chunk, 0, chunk.length, pos);
          pos += chunk.length;
        }
      } catch (e) {
        why = e.message;
      } finally {
        clearTimeout(timer);
      }
      idle = pos > before ? 0 : idle + 1;
      if (idle >= 5) throw new Error(`包みを取ってこられません（通信を確かめてください）：${why}`);
      if (pos <= end) await new Promise((ok) => setTimeout(ok, 1000));
    }
  };
  try {
    await Promise.all(ranges(art.size_in_bytes, 4).map(part));
  } finally {
    closeSync(fd);
  }
  const digest = `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;
  if (art.digest && art.digest !== digest) throw new Error('取ってきた包みのハッシュが GitHub の記録と違います');
}

/** その版の包みがある Release の実行（既定のブランチ）を、新しい順に探して dir に取ってくる。戻り：取ってきた包みのパス */
export async function download(version, dir) {
  const branch = ghJson(`repos/${REPO}`).default_branch;
  const query = `status=success&per_page=30&branch=${encodeURIComponent(branch)}`;
  const runs = ghJson(`repos/${REPO}/actions/workflows/release.yml/runs?${query}`).workflow_runs ?? [];
  for (const r of runs) {
    // 包みは大きいので、取ってくる前に、その実行のコミットの package.json で版を確かめる
    const pkg = ghJson(`repos/${REPO}/contents/package.json?ref=${r.head_sha}`);
    const v = JSON.parse(Buffer.from(pkg.content, 'base64').toString('utf8')).version;
    if (cmpVersion(v, version) < 0) break; // 新しい順に見ているので、目当てより古い版に来たら、もうない
    if (v !== version) continue;
    const arts = ghJson(`repos/${REPO}/actions/runs/${r.id}/artifacts?name=${ARTIFACT}`).artifacts ?? [];
    const art = arts.find((a) => !a.expired);
    if (!art) continue;
    const zip = path.join(dir, `${ARTIFACT}.zip`);
    try {
      await downloadZip(art, zip);
      if (win) run('tar', ['-xf', zip, '-C', dir], {quiet: true});
      else run('unzip', ['-o', '-q', zip, '-d', dir], {quiet: true});
    } finally {
      rmSync(zip, {force: true});
    }
    const file = readdirSync(dir).find((f) => /\.(appx|msix)$/i.test(f) && versionOf(f) === version);
    if (!file) throw new Error(`取ってきた包みの中に、版 ${version} の .appx がありません`);
    return {file: path.join(dir, file), runId: r.id, url: r.html_url};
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

async function main(argv) {
  const has = (f) => argv.includes(f);
  const at = argv.indexOf('--version');
  const version = at >= 0 ? argv[at + 1] : JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`版の形が正しくありません：${version}`);
  if (has('--fetch')) {
    const missing = checkGh();
    if (missing.length) throw new Error(`足りないもの：\n- ${missing.join('\n- ')}`);
    const dir = path.join(homedir(), 'Downloads', `palette-note-store-${version}`);
    const had = existsSync(dir) && readdirSync(dir).find((f) => /\.(appx|msix)$/i.test(f) && versionOf(f) === version);
    if (had) return void console.log(`もう取ってきてあります：${path.join(dir, had)}`);
    mkdirSync(dir, {recursive: true});
    console.log(`版 ${version} の Store 用の包みを GitHub から取ってきます（200 MB 以上。数分かかります）…`);
    const got = await download(version, dir).catch((e) => {
      if (!readdirSync(dir).length) rmdirSync(dir); // 取れなかったら、空のフォルダを残さない
      throw e;
    });
    console.log(`取ってきました（ハッシュも確かめました）：${got.file}\n作った実行：${got.url}`);
    return;
  }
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
    const got = await download(version, dir);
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
    await main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
