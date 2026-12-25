// 設定（SPEC §12.2）。学期・授業・保存先・クイズ・見た目、下に LMS との連携（任意）と同期。変更はすぐ保存する。
import {AI_CONSENT_VERSION, AI_NOT_SENDS, AI_SENDS} from '../../shared/policy.js';
import {confirmDialog, esc, liveBox, promptDialog, toast} from '../ui-kit.js';
import {universityField} from '../university-pick.js';
import {reload, state} from '../store.js';
import {ROLES, USES, appStore, appStoreEdition, features, importFor, lmsFor} from '../../shared/profile.js';
import {sharedHost} from '../../shared/import-sites.js';
import {liteDeleteNote, renderLite} from './lite.js';

const api = window.daigaku;
const fmtDate = (iso) =>
  iso
    ? new Date(iso).toLocaleString('ja-JP', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'})
    : 'まだ';

/** 自動ログイン（SPEC §6.4）：オンなら「やめる」、オフなら ID とパスワードの欄 */
function autoLogin(c) {
  // 統合認証のページ（別のホスト）には、見えるログイン窓で一度通ったところにだけ入力する。まだ通っていなければ案内する
  const learned = (() => {
    try {
      return JSON.parse(c.allowed_hosts_json ?? '[]').length > 0;
    } catch {
      return false;
    }
  })();
  const form = (
    label
  ) => `<div data-form="${esc(c.id)}" style="display:grid; gap: var(--space-1); max-width: 360px; margin-top: var(--space-1)">
      <label class="sr-only" for="st-user-${esc(c.id)}">ID</label><input class="input" id="st-user-${esc(c.id)}" placeholder="ID（学籍番号など）" autocomplete="username">
      <label class="sr-only" for="st-pass-${esc(c.id)}">パスワード</label><input class="input" id="st-pass-${esc(c.id)}" type="password" placeholder="パスワード" autocomplete="current-password">
      <div><button class="btn btn--small" data-save-pass="${esc(c.id)}">${label}</button></div>
    </div>`;
  // オンなのに保存した ID・パスワードを読めない（キーチェーンで拒否された・アプリの署名が変わったなど）：その場で入れ直せるようにする（v0.18.10）
  if (c.save_password && c.password_unreadable)
    return `<div style="margin-top: 6px"><div class="muted">自動ログイン：オン。<strong>保存した ID とパスワードを読めません。</strong>入れ直すと、次の同期から自動でログインします <button class="btn btn--small" data-forget-pass="${esc(c.id)}">自動ログインをやめる</button></div>${form('入れ直す')}</div>`;
  if (c.save_password)
    return `<div class="muted" style="margin-top: 6px">自動ログイン：オン${learned ? '' : '。<strong>最初に一度「ログイン」で窓からログインしてください</strong>'} <button class="btn btn--small" data-forget-pass="${esc(c.id)}">自動ログインをやめる</button></div>`;
  // 保存したパスワードが続けて 2 回通らず、アプリが止めた（v0.19.2）：理由と時刻を出し、欄を開いておく
  const stopped = c.auto_login_stopped;
  if (stopped)
    return `<details open style="margin-top: 6px"><summary class="muted">自動ログイン：オフ（${esc(fmtDate(stopped.at))} に止めました）</summary>
    <div class="muted" style="margin-top: 4px">保存した ID かパスワードで、続けて 2 回ログインできなかったため止めました。パスワードを変えていなければ、パスワードの欄を空のまま押すと、保存したもので自動ログインを戻せます</div>
    ${form('保存してオンにする')}</details>`;
  return `<details style="margin-top: 6px"><summary class="muted">自動ログイン：オフ</summary>
    ${form('保存してオンにする')}</details>`;
}

/** クイズ（SPEC §11.8・§11.9）：問題を作る AI・同意・問題の数と種類・モデル・上限 */
const TYPE_NAMES = {choice: '選択', tf: '正誤', cloze: '穴埋め', num: '数値', card: '記述'};
// 問題を作る AI（SPEC §11.8）：Claude API キー・このパソコンの Claude Code・Codex
const ENGINE_NOTE = {
  api: '使った分だけ課金（1 回およそ十数円）',
  'claude-code': 'Claude の契約（Pro・Max など）で使えます',
  codex: 'ChatGPT の契約で使えます'
};
function engineChoice(q) {
  const engine = q.key?.engine ?? 'api';
  const row = (id) => {
    const found = id === 'api' ? null : q.cli?.[id];
    const state =
      id === 'api'
        ? q.key?.apiKey
          ? `キー ••••${esc(q.key.last4 ?? '')}`
          : 'キー未登録'
        : q.cli == null
          ? '探しています…'
          : found
            ? `v${esc(found.version)}`
            : '見つかりません';
    const off = id !== 'api' && !found;
    return `<label class="qz-engine${off ? ' qz-engine--off' : ''}"><input type="radio" name="qz-engine" value="${id}"${id === engine ? ' checked' : ''}${off ? ' disabled' : ''}>
      <span><strong>${esc(q.engines?.[id] ?? id)}</strong> <span class="muted">${state}${id === engine && q.key?.set ? '・使用中' : ''}</span><br><span class="muted">${esc(ENGINE_NOTE[id])}</span></span></label>`;
  };
  // iPad：Claude Code・Codex はパソコンのコマンドなので、API キーだけ（v0.39.0）。
  // Mac App Store の版も API キーだけ（App Sandbox の中からは、ほかのアプリのコマンドとその契約の情報を使えない）
  if (onPad() || appStore())
    return `<fieldset class="qz-engines"><legend class="sr-only">使う AI</legend>${row('api')}</fieldset>`;
  return `<fieldset class="qz-engines"><legend class="sr-only">使う AI</legend>
      ${['api', 'claude-code', 'codex'].map(row).join('')}
      <div><button type="button" class="btn btn--small btn--quiet" data-quiz-detect>Claude Code・Codex を探し直す</button></div>
    </fieldset>`;
}
let cliDetected = false; // このアプリを開いてから探したか
function quizSection(q) {
  if (!q) return '';
  const engine = q.key?.engine ?? 'api';
  const consentOk = q.consent?.version === AI_CONSENT_VERSION && (q.consent.engine ?? 'api') === engine;
  const apiKey = q.key?.apiKey
    ? `<p>API キー <code>••••${esc(q.key.last4)}</code> <button class="btn btn--small btn--danger btn--quiet" data-quiz-removekey>消す</button></p>`
    : `<div class="qz-apikey" style="display:flex; gap: var(--space-1); align-items:end"><label style="flex:1">API キー（<button type="button" class="link" data-action="open-external" data-url="https://console.anthropic.com/settings/keys">取得</button>）<input class="input" id="qz-key" type="password" placeholder="sk-ant-…" autocomplete="off" data-keep="off"></label><button class="btn btn--primary" data-quiz-setkey>保存して使う</button></div>`;
  // 同意：済んでいれば 1 行。まだなら送る内容（畳む）とチェック
  const consent = `${consentOk ? `<p class="muted" data-qz-agreed>${consentLine(q.consent)}</p>` : ''}
    <div data-qz-consent${consentOk ? ' hidden' : ''}><details class="consent"><summary>AI に送る内容</summary>
         <p><strong>送る</strong>：${AI_SENDS.map(esc).join('。')}。</p>
         <p><strong>送らない</strong>：${AI_NOT_SENDS.map(esc).join('。')}。</p>
         <p><strong>送り先</strong>：Claude API キー・Claude Code は Anthropic、Codex は OpenAI。</p>
       </details>
       <label style="display:block; margin: var(--space-1) 0"><input type="checkbox" id="qz-consent"> 送る内容に同意する</label></div>`;
  // 出し分けに使う今の状態（bind の syncEngine が読む）
  const key = `<div data-qz-state data-engine="${esc(engine)}" data-agreed="${consentOk ? '1' : ''}" data-ready="${q.key?.set ? '1' : ''}" hidden></div>
       ${engineChoice(q)}
       <div data-qz-api${engine === 'api' ? '' : ' hidden'}>${apiKey}</div>
       ${consent}
       <div class="actions" data-qz-use${(engine === 'api' && !q.key?.apiKey) || (consentOk && q.key?.set) ? ' hidden' : ''}><button class="btn btn--primary" data-quiz-engine>この AI を使う</button></div>`;
  const mix = Object.entries(TYPE_NAMES)
    .map(
      ([t, label]) =>
        `<label>${label}<input class="input" type="number" min="0" max="30" id="qz-mix-${t}" value="${q.mix?.[t] ?? 0}"></label>`
    )
    .join('');
  const pad = onPad();
  const model = `<label>モデル（API キー・Claude Code）<select class="input" id="qz-model">${Object.entries(
    q.models ?? {}
  )
    .map(([id, label]) => `<option value="${esc(id)}" ${id === q.model ? 'selected' : ''}>${esc(label)}</option>`)
    .join('')}</select></label>`;
  const perMonth = `<label>月の費用の上限（ドル・API キー）<input class="input" type="number" min="0.5" max="500" step="0.5" id="qz-permonth" value="${q.perMonthUsd}"></label>`;
  // Palette AI（AI ペン。v0.39.0）：資料で足りないときにウェブで調べるか
  const pen = `<section class="card" id="st-pen"><h3>Palette AI（AI ペン）</h3>
    <p class="muted" style="margin: 0 0 4px">ツールバーか筆箱の AI ペンで資料を囲む・線を引くと、その所について質問できます。答えは資料をいちばんの根拠にし、足りないところを一般的な知識で補います。</p>
    <label style="display:block"><input type="checkbox" id="pen-web"${q.penWeb === false ? '' : ' checked'}${engine === 'api' ? '' : ' disabled'}> 資料と一般的な知識で足りないときは、ウェブで調べて補う（API キーのときだけ。検索 1 回 およそ 1.5 円）</label>
  </section>`;
  const usage = [
    pad ? '' : `今日の作成 ${q.today} ／ ${q.perDay} 回`,
    engine === 'api' ? `今月 $${(q.monthUsd ?? 0).toFixed(2)} ／ $${q.perMonthUsd}` : ''
  ]
    .filter(Boolean)
    .join('・');
  const tune = pad
    ? `<section class="card"><h3>AI の設定</h3>
    <div style="display:grid; grid-template-columns: 1fr 1fr; gap: var(--space-2)">${model}${perMonth}</div>
    <div class="actions"><button class="btn" data-quiz-save>保存</button></div>
  </section>`
    : `<section class="card"><h3>1 回に作る問題</h3>
    <p class="muted" style="margin: 0 0 4px">種類ごとの数（合計 1〜30 問）</p>
    <div class="qz-mix">${mix}</div>
    <div style="display:grid; grid-template-columns: 1fr 1fr; gap: var(--space-2); margin-top: var(--space-2)">
      ${model}
      <label>1 日に作れる回数<input class="input" type="number" min="1" max="200" id="qz-perday" value="${q.perDay}"></label>
      ${perMonth}
    </div>
    <div class="actions"><button class="btn" data-quiz-save>保存</button></div>
  </section>`;
  return `<section class="card" id="st-quiz"><h3>使う AI</h3>
    ${key}
    <p class="muted" style="margin: var(--space-1) 0 0">${usage}</p>
  </section>
  ${pen}
  ${tune}`;
}

/**
 * 設定する前からダウンロードにあったファイルを探して取り込み、結果を知らせる（今学期の期間にダウンロードしたものだけ。v0.17.0）。
 * オンにしたとき（セットアップ・設定）と、設定の「すでにダウンロードしたファイルを探す」から
 */
export async function scanDownloads({quietNoTerm = false} = {}) {
  const r = await api['import.scan']();
  if (r?.error) return toast(r.error, {error: true});
  if (r.noTerm && quietNoTerm) return;
  if (r.noTerm)
    return toast(
      '今学期が設定されていないため、すでにダウンロードしたファイルは探していません（学期を設定すると探せます）'
    );
  const parts = [
    r.imported ? `${r.imported} 件を入れました` : '',
    r.pending ? `${r.pending} 件はホームの「振り分け待ち」です` : ''
  ].filter(Boolean);
  toast(
    parts.length
      ? `ダウンロード済みの授業資料（${r.term}の期間）：${parts.join('・')}`
      : `${r.term}の期間にダウンロードした授業資料で、新しく取り込むものはありませんでした`
  );
}

/** 'YYYY-MM-DD' を「2026年10月1日」に（読みやすく） */
const jaDate = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d ?? '');
  return m ? `${m[1]}年${Number(m[2])}月${Number(m[3])}日` : esc(d ?? '');
};

/** ブラウザの準備の状態。技術的な文言は「くわしく」の中へ */
export function browserState(b) {
  if (b?.state === 'ready') return '用意できています';
  if (b?.state === 'pending') return '準備中…（初回だけ数分）';
  return `準備に失敗しました。ネットにつながっているか確かめて、「準備し直す」を押してください。${b?.message ? `<details class="muted"><summary>くわしく</summary>${esc(b.message)}</details>` : ''}`;
}

// 設定のタブ。#/settings?tab=<鍵>（focus=quiz はクイズのタブ）。前は 1 枚に全部並べていて、探しにくかった
const TABS = [
  ['basic', '基本'],
  ['lms', '授業と資料'],
  ['quiz', 'AI・クイズ'],
  ['mobile', 'スマホ'],
  ['data', 'データ'],
  ['about', '情報']
];
// iPad（window.daigaku.pad）：スマホ連携はパソコンだけなので、そのタブは出さない（v0.32.4。前は空の画面・「準備できませんでした」が出た）。
// AI のタブは、iPad のアプリ（キーチェーンに API キーを置ける）なら出す（v0.39.0。AI ペンと、問題への質問）
const onPad = () => !!window.daigaku?.pad;
// 社会人（LMS をつないでいない）には「授業と資料」のタブを出さない（中身が大学の授業のものだけ。v0.44.0）
const noSchoolTab = () =>
  state.data?.settings?.role === 'worker' && !(state.data?.connections ?? []).some((c) => c.kind !== 'manual');
const tabsHere = () =>
  TABS.filter(
    ([k]) => !(onPad() && (k === 'mobile' || (k === 'quiz' && !state.data?.quiz))) && !(k === 'lms' && noSchoolTab())
  );
export const settingsTab = (route) => {
  const q = new URLSearchParams(route.split('?')[1] ?? '');
  const tab = q.get('tab') ?? (q.get('focus') === 'quiz' ? 'quiz' : 'basic');
  return tabsHere().some(([k]) => k === tab) ? tab : 'basic';
};

export function renderSettings({data}, route = '/settings') {
  const s = data.settings;
  const hidden = data.courses.filter((c) => c.hidden);
  // 「手動」の接続はアプリの中の仕組み（自分のファイルの置き場）なので出さない。同期の設定は LMS をつないだときだけ出す
  const lmsConns = data.connections.filter((c) => c.kind !== 'manual');
  const hasLms = lmsConns.length > 0;
  const tab = settingsTab(route);
  const f = features({role: s.role, uses: s.uses, university: s.university});
  // 大学の LMS の欄：つなげる大学（profile.js の LMS_SERVICES）の学生だけ（前につないだ接続がある人には、その接続を出す）
  const svc = lmsFor(s.university);
  const lmsName = svc?.name ?? (lmsConns.length === 1 ? lmsConns[0].label : 'LMS');
  // Mac App Store の版は出さない（profile.js の appStore）
  const showManabo = !appStore() && (hasLms || (s.role === 'student' && !!svc) || !s.role);
  const imp = s.import ?? {enabled: false, mode: 'ask', sites: []};
  // Teams の資料の置き場所（大学ごとの SharePoint）と、ほかのサイト（v0.17.2）
  const teamsSites = imp.sites.filter((h) => /\.sharepoint\.com$/.test(h));
  const others = imp.sites.filter((h) => !/\.sharepoint\.com$/.test(h));
  queueMicrotask(bind);
  const tabs = `<nav class="settings__tabs" role="tablist" aria-label="設定">${tabsHere()
    .map(
      ([k, l]) =>
        `<button type="button" role="tab" class="settings__tab" aria-selected="${k === tab}" data-action="nav" data-route="/settings?tab=${k}">${l}</button>`
    )
    .join('')}</nav>`;
  const cloudCard =
    '<section class="card" id="st-cloud"><h3>同期（パソコンと iPad）</h3><div data-v="cloud">読み込み中…</div></section>';
  const panels = {
    basic: `
      <section class="card" id="st-profile"><h3>使い方</h3>
        <div style="display:grid; grid-template-columns: 1fr 1fr; gap: var(--space-2)">
          <label>使う人<select class="input" id="st-role">${s.role ? '' : '<option value="">（未設定）</option>'}${Object.entries(
            ROLES
          )
            .map(([v, l]) => `<option value="${v}" ${s.role === v ? 'selected' : ''}>${l}</option>`)
            .join('')}</select></label>
          ${s.role === 'student' ? `<div style="grid-column: 1 / -1">${universityField({code: s.universityCode, name: s.university, id: 'st-univ'})}</div><label style="grid-column: 1 / -1">大学のサイトの URL（任意。ダウンロードした授業資料の自動取り込みで、大学のサイトから落としたファイルか見分けます）<input class="input" id="st-univ-url" type="url" maxlength="300" placeholder="例：https://www.example-u.ac.jp/" value="${esc(s.universityDomain ? `https://${s.universityDomain}/` : '')}"></label>` : ''}
        </div>
        ${
          s.role === 'student'
            ? `<label style="display:block; margin-top: var(--space-2)"><input type="checkbox" id="st-catalog" ${s.catalogShare ? 'checked' : ''}> 同じ大学の授業の候補・時間割の型を使う</label>
        <p class="muted" style="margin: 2px 0 0">授業名を入れるとき、同じ大学の人が入れた授業名・担当教員・教室を候補に出します。時間割の型（曜日・何限まで・時刻）を決めていないときは、同じ大学の人が使っている型を入れます。代わりに、あなたが入れた授業名・担当教員・教室と時間割の型も、だれのものか分からない形で開発者のサーバーに送ります（2 人以上が同じものを入れたときだけ、ほかの人に出ます）。${s.universityCode ? '' : '上の大学名を一覧から選ぶと使えます。'}</p>`
            : ''
        }
        ${s.role ? `<p class="muted" style="margin: var(--space-2) 0 4px">使う機能（ホームに出すもの）</p>${USES[s.role].map(([k, l]) => `<label style="display:block"><input type="checkbox" data-st-use="${k}" ${s.uses.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}` : ''}
      </section>
      <section class="card"><h3>見た目</h3>
        <label>テーマ<select class="input" id="st-theme">${[
          ['system', onPad() ? 'iPad に合わせる' : 'パソコンに合わせる'],
          ['light', '明るい'],
          ['dark', '暗い']
        ]
          .map(([v, l]) => `<option value="${v}" ${s.theme === v ? 'selected' : ''}>${l}</option>`)
          .join('')}</select></label>
        <div class="about__row" style="margin-top: var(--space-2)"><button class="btn btn--small" data-action="nav" data-route="/kisekae">ノートの着せ替え</button><button class="btn btn--small" data-action="nav" data-route="/fudebako">ペン（持ち物）</button></div>
      </section>
      <section class="card"><h3>勉強時間</h3>
        <label style="display:block"><input type="checkbox" id="st-study" ${s.studyTime === false ? '' : 'checked'}> 勉強時間を記録して、ホームに出す</label>
        <p class="muted" style="margin: 2px 0 0">資料を開いて読んだり書いたりしている時間と、クイズを解いている時間を数えます（3 分何もしないと止まります）。記録はこの端末と、同期しているときは自分の端末どうしにだけ置きます。</p>
      </section>
      <section class="card" data-pc-only><h3>通知と起動</h3>
        <label style="display:block"><input type="checkbox" id="st-notify" ${s.notifications === false ? '' : 'checked'}> ${f.school ? '締め切り・出席・新しい資料・クイズの完成・同期の失敗を通知する' : '締め切り・クイズの完成を通知する'}</label>
        ${s.openAtLogin?.available ? `<label style="display:block; margin-top: var(--space-1)"><input type="checkbox" id="st-login" ${s.openAtLogin?.on ? 'checked' : ''}> パソコンの起動時にパレットノートを開く</label>` : ''}
      </section>
      ${
        hidden.length
          ? `<section class="card"><h3>${f.school ? '非表示の授業・フォルダ' : '非表示のフォルダ'}</h3>
              <ul style="padding-left: 1.2em">${hidden.map((c) => `<li style="margin-bottom: 6px">${esc(c.name)} <button class="btn btn--small" data-show-course="${esc(c.id)}">${c.kind === 'folder' ? 'ホームに戻す' : 'ホームに戻す（同期も再開）'}</button></li>`).join('')}</ul>
            </section>`
          : ''
      }`,
    lms: `
      ${
        f.terms
          ? `<section class="card"><h3>学期</h3>
        ${data.terms.length ? `<ul style="padding-left: 1.2em">${data.terms.map((t) => `<li>${t.year} ${esc(t.label)} <span class="muted">${jaDate(t.start_date)}〜${jaDate(t.end_date)}・${t.rounds} 回${t.periods_json ? '' : '・<b>時限の時刻が未設定</b>（決めると、時間割に時刻が出て、授業のあとに出席を聞けます）'}</span></li>`).join('')}</ul>` : '<p class="muted">学期がありません。</p>'}
        <button class="btn" data-action="nav" data-route="/settings/term">${data.terms.length ? '学期を編集' : '学期を設定'}</button>
      </section>`
          : ''
      }
      ${
        showManabo
          ? `<section class="card" data-pc-only id="st-lms"><h3>${esc(lmsName)}</h3>
        ${
          lmsConns.length
            ? `<ul style="padding-left: 1.2em">${lmsConns
                .map(
                  (
                    c
                  ) => `<li style="margin-bottom: 6px"><span data-rename-box><span data-rename-target>${esc(c.label)}</span> <button type="button" class="rename-btn" data-action="rename" data-what="conn" data-id="${esc(c.id)}" data-value="${esc(c.label)}" title="名前を変える" aria-label="${esc(c.label)}の名前を変える">✎</button></span> <span class="muted">前回の同期 ${esc(fmtDate(c.last_sync_at))}${c.status !== 'ok' ? ` ・ <strong>${c.status === 'login-required' ? 'ログインが必要' : esc(c.status)}</strong>` : ''}</span>
                    <span style="display:inline-flex; gap: 6px; margin-left: 8px">
                      ${c.kind !== 'manual' ? `<button class="btn btn--small${c.status === 'login-required' ? ' btn--primary' : ''}" data-login="${esc(c.id)}"${c.connector_id === 'canvas' ? ' data-in-app="1"' : ''}>ログイン</button>` : ''}
                      <button class="btn btn--small btn--danger btn--quiet" data-remove-conn="${esc(c.id)}">消す</button>
                    </span>${c.kind === 'recipe' ? autoLogin(c) : ''}</li>`
                )
                .join('')}</ul>`
            : ''
        }
        ${lmsConns.length ? '' : `<button class="btn btn--primary" data-action="nav" data-route="/settings/lms">${esc(lmsName)} とつなぐ</button>`}
        ${data.browser?.state === 'failed' || data.browser?.state === 'pending' ? `<div class="muted" style="margin-top: var(--space-2)">${esc(lmsName)} を読むブラウザ：${browserState(data.browser)} <button class="btn btn--small" data-action="install-browser" ${data.browser?.state === 'pending' ? 'disabled' : ''}>準備し直す</button></div>` : ''}
      </section>`
          : ''
      }
      ${
        importFor(s.role)
          ? `<section class="card" data-pc-only id="st-import"><h3>授業資料を自動で取り込む</h3>
        <label style="display:block"><input type="checkbox" id="st-import-on" ${imp.enabled ? 'checked' : ''}> 取り込む</label>
        ${
          imp.enabled
            ? `<label style="display:block; margin-top: var(--space-1)"><input type="radio" name="st-import-mode" value="ask" ${imp.mode === 'auto' ? '' : 'checked'}> 入れる前に聞く（ホームの「振り分け待ち」）</label>
        <label style="display:block"><input type="radio" name="st-import-mode" value="auto" ${imp.mode === 'auto' ? 'checked' : ''}> 授業と回が分かったら聞かずに入れる</label>
        <div class="about__row" style="margin-top: var(--space-1)"><button class="btn btn--small" id="st-import-scan">すでにダウンロードしたファイルを探す</button></div>
        <p class="muted" style="margin: var(--space-2) 0 4px">大学のサイト：${s.universityDomain ? `<code>${esc(s.universityDomain)}</code>${s.university ? `（${esc(s.university)}）` : ''}` : '未登録（基本 → 大学のサイトの URL）'}</p>
        <p class="muted" style="margin: 0 0 4px">ほかの大学のサイト</p>
        ${others.length ? `<ul style="padding-left: 1.2em">${others.map((h) => `<li><code>${esc(h)}</code>${sharedHost(h) ? ' <span class="muted">（共通のサービスなので使っていません）</span>' : ''} <button class="btn btn--small btn--quiet" data-import-site-remove="${esc(h)}">外す</button></li>`).join('')}</ul>` : ''}
        <div class="about__row"><input class="input" id="st-import-site" type="url" placeholder="https://〇〇.app.box.com/" style="max-width: 22em"><button class="btn btn--small" id="st-import-site-add">足す</button></div>`
            : ''
        }
      </section>
      <details class="card st-teams" data-pc-only id="st-teams"><summary><h3>Teams と連携</h3>${teamsSites.length ? `<span class="muted">${teamsSites.length} か所を覚えています</span>` : ''}</summary>
        <p class="muted">大学の SharePoint のアドレスを覚えると、Teams の資料を取り込めます。</p>
        ${imp.enabled ? '' : '<p role="status">「授業資料を自動で取り込む」をオンにすると使えます。</p>'}
        <ol class="st-teams__how">
          <li>Teams で資料のファイルを開き、「…」→「ブラウザーで開く」（または「SharePoint で開く」）を押す</li>
          <li>ブラウザのアドレス欄の <code>https://〇〇.sharepoint.com/…</code> をコピーして、下に貼る</li>
        </ol>
        ${teamsSites.length ? `<ul style="padding-left: 1.2em">${teamsSites.map((h) => `<li><code>${esc(h)}</code> <button class="btn btn--small btn--quiet" data-import-site-remove="${esc(h)}">外す</button></li>`).join('')}</ul>` : '<p class="muted">まだ覚えていません。</p>'}
        <div class="about__row"><input class="input" id="st-teams-site" type="url" placeholder="https://〇〇.sharepoint.com/sites/…" style="max-width: 24em"><button class="btn btn--small" id="st-teams-site-add">覚える</button></div>
      </details>`
          : ''
      }
      ${
        hasLms
          ? `<section class="card" data-pc-only><h3>同期</h3>
        <div style="display:grid; grid-template-columns: 1fr 1fr; gap: var(--space-2)">
          <label>毎日の時刻<input class="input" id="st-time" type="time" value="${esc(s.syncTime)}"></label>
          <label>途中の確認<select class="input" id="st-every">${[0, 1, 3, 6].map((h) => `<option value="${h}" ${s.everyHours === h ? 'selected' : ''}>${h ? `${h} 時間ごと` : 'しない'}</option>`).join('')}</select></label>
        </div>
        <label style="display:block; margin-top: var(--space-2)"><input type="checkbox" id="st-class" ${s.classStart ? 'checked' : ''}> 授業の始まる時刻にも同期する</label>
      </section>
      <section class="card" data-pc-only id="st-history"><h3>同期の記録</h3><div data-v="sync-history">読み込み中…</div></section>`
          : ''
      }`,
    quiz: data.quiz ? quizSection({...data.quiz, consent: data.settings.aiConsent}) : '',
    mobile: `<section class="card" id="st-mobile"><h3>スマホ</h3><div data-v="mobile">読み込み中…</div></section>`,
    // ライトを申し込める版は、量を売る「プラン」が下に隠れないように、「同期」と並べて先頭に出す
    data: `${data.lite ? `${cloudCard}<section class="card" id="st-lite"><h3>プラン</h3><div class="lite" data-v="lite">読み込み中…</div></section>` : ''}
      <section class="card" data-pc-only><h3>保存先</h3>
        <p><code>${esc(s.root)}</code>${s.root === s.defaultRoot ? ' <span class="muted">（既定）</span>' : ''}</p>
        <div class="about__row"><button class="btn btn--small" data-action="open-root">開く</button><button class="btn btn--small" data-action="pick-dir">変える…</button>${s.root !== s.defaultRoot ? '<button class="btn btn--small btn--quiet" data-action="reset-dir">既定に戻す</button>' : ''}</div>
      </section>
      <section class="card" id="st-data"><h3>バックアップ</h3>
        <p class="muted">資料のファイルは含みません。${onPad() ? '' : '毎日自動で 7 日分取っています。'}</p>
        <div class="about__row"><button type="button" class="btn btn--small" data-backup="export">書き出す</button><button type="button" class="btn btn--small" data-backup="import">読み込む…</button><button type="button" class="btn btn--small btn--quiet" data-backup="dir" data-pc-only>自動バックアップを開く</button></div>
      </section>
      ${data.lite ? '' : cloudCard}`,
    about: `
      <section class="card" data-pc-only data-mas-hide id="st-plan"><h3>プラン</h3><div data-v="plan">読み込み中…</div></section>
      <section class="card" id="st-about"><h3>情報</h3>
        ${
          // App Store で配る版（iPad・Mac App Store）は試験中の表示を出さない（審査の決まり 2.2。profile.js の appStoreEdition）
          appStoreEdition()
            ? `<p>パレットノート ${esc(data.version)}</p>`
            : `<p>パレットノート ${esc(data.version)}<span class="about__alpha">α 版</span></p>
        <p class="muted">試験中の版です。大切な資料は元の場所にも残してください。</p>`
        }
        <div class="about__row"><button type="button" class="btn btn--small" data-action="policy">利用規約とプライバシーポリシー</button><button type="button" class="btn btn--small" data-action="notices">ライセンス</button></div>
        <div class="about__row" data-pc-only><button type="button" class="btn btn--small btn--quiet" data-action="open-data-dir">データの場所を開く</button><button type="button" class="btn btn--small btn--quiet" data-action="open-logs">ログを開く</button></div>
        <p class="muted">不具合の報告：GitHub の Peyangpiece/Daigaku-Note（Issues）</p>
      </section>`
  };
  return `
    <nav class="page-nav">
      <h2>設定</h2>
    </nav>
    <div class="settings">
      ${tabs}
      <div class="settings__grid" role="tabpanel">${panels[tab]}</div>
    </div>`;
}

/** AI への同意の記録の 1 行 */
function consentLine(c) {
  if (!c?.at) return 'AI に送る内容への同意の記録がありません。';
  const at = new Date(c.at).toLocaleString('ja-JP', {dateStyle: 'medium', timeStyle: 'short'});
  return c.version === AI_CONSENT_VERSION
    ? `送る内容に同意済み（${esc(at)}）`
    : '送る内容が変わりました。同意し直してください。';
}

/**
 * プラン（無料版・有料版。パソコンのアプリだけ。main/plan.js・docs/PLAN.md）：今のプランと使っている数、
 * 有料版を買う（月 300 円のサブスクリプション）・管理する、招待コードを入れる・外す
 */
let planWait = null;
export async function renderPlan(box, st = null) {
  if (!liveBox(box)) return;
  const s = st ?? (await api['plan.status']());
  box = liveBox(box);
  if (!box) return;
  if (s?.error) return void (box.textContent = s.error);
  const until = s.expiresAt ? new Date(new Date(s.expiresAt).getTime() - 1).toLocaleDateString('ja-JP') : '';
  const used = (what, label) =>
    `<li>${label}：${s.usage[what]} / ${s.limits[what]}${s.usage[what] >= s.limits[what] ? ' <span class="muted">（これ以上は増やせません）</span>' : ''}</li>`;
  // 制限をかける前（買う場所がまだない）：数の制限はない。招待コードは、同期のサーバーに置ける量のために入れられる
  const head = !s.enforced
    ? `<p class="muted">この版では、アプリの機能を数の制限なしで使えます。同期のサーバーに置ける量だけは、無料版 200 MB・有料版 5 GB です（招待コードを入れると有料版になります）。</p>${
        s.via === 'code'
          ? `<p><strong>有料版</strong>（招待コード・${esc(until)} まで）</p><p class="muted">コード ${esc(s.code)}</p>`
          : ''
      }`
    : !s.paid
      ? `<p><strong>無料版</strong>${s.expired ? '<span class="muted">（有料版の期限が切れました）</span>' : ''}</p>
      <ul style="padding-left: 1.2em">${used('materials', '入れた資料')}${used('notes', 'ノート')}${state.data?.settings?.role === 'worker' ? '' : '<li>大学の LMS からの自動の取り込み：有料版だけ</li>'}</ul>
      <p class="muted">すでに持っている資料とノートは、数を超えていてもそのまま使えます。</p>`
      : s.via === 'sub'
        ? `<p><strong>有料版</strong>（サブスクリプション・月 300 円）</p><p class="muted">${
            s.sub?.cancelAtPeriodEnd ? `解約済み：${esc(until)} まで有料版です` : `次の更新：${esc(until)} ごろ`
          }</p>`
        : `<p><strong>有料版</strong>（招待コード・${esc(until)} まで）</p><p class="muted">コード ${esc(s.code)}</p>`;
  const buy =
    !s.sub && s.buyUrl
      ? `<button type="button" class="btn btn--small" data-plan-buy>有料版にする（月 300 円）</button>`
      : '';
  const manage = s.sub
    ? '<button type="button" class="btn btn--small btn--quiet" data-plan-portal>サブスクリプションを管理</button>'
    : '';
  const waiting = s.pending
    ? '<p class="muted" data-plan-wait>支払いの画面をブラウザで開きました。支払いが済むと、数秒で有料版になります。</p>'
    : '';
  const revoked = s.revoked
    ? `<p class="muted">招待コード ${esc(s.revoked)} は、管理者が止めたので外しました。</p>`
    : '';
  box.innerHTML = `${head}${revoked}${waiting}
    <div class="about__row">${buy}${manage}</div>
    <details${s.code ? ' open' : ''}><summary class="muted">招待コードをお持ちの方</summary>
      <div class="about__row"><input class="input" id="plan-code" placeholder="PN1-…" autocomplete="off" spellcheck="false" style="max-width: 24em" aria-label="招待コード"><button type="button" class="btn btn--small" data-plan-redeem>${s.code ? 'コードを入れ直す' : 'コードを入れる'}</button>${s.code ? '<button type="button" class="btn btn--small btn--quiet" data-plan-remove>コードを外す</button>' : ''}</div>
    </details>`;
  const on = (sel, fn) => {
    const el = box.querySelector(sel);
    if (el) el.onclick = fn;
  };
  on('[data-plan-buy]', async () => {
    const r = await api['plan.buy']();
    if (r?.error) return toast(r.error, {error: true});
    renderPlan(box, r);
  });
  on('[data-plan-portal]', async () => {
    const r = await api['plan.portal']();
    if (r?.error) return toast(r.error, {error: true});
    toast('ブラウザで管理画面を開きました。解約やカードの変更ができます');
  });
  on('[data-plan-redeem]', async () => {
    const r = await api['plan.redeem']({code: box.querySelector('#plan-code').value});
    if (r?.error) return toast(r.error, {error: true});
    toast('有料版になりました');
    renderPlan(box, r);
    reload().catch(() => {});
  });
  on('[data-plan-remove]', async () => {
    if (
      !(await confirmDialog('招待コードを外しますか？ ほかに有料版の証明がなければ無料版に戻ります。', {
        ok: '外す',
        danger: true
      }))
    )
      return;
    const r = await api['plan.remove']();
    if (r?.error) return toast(r.error, {error: true});
    renderPlan(box, r);
  });
  // 支払いを待つあいだは 4 秒ごとに聞く（この画面を閉じたらやめる。アプリは 6 時間ごとにも聞く）
  clearTimeout(planWait);
  if (s.pending)
    planWait = setTimeout(async () => {
      if (!box.isConnected) return;
      const r = await api['plan.refresh']();
      if (r?.via === 'sub' && !r.error) {
        toast('有料版になりました。ありがとうございます');
        reload().catch(() => {});
      }
      renderPlan(box, r?.error ? null : r);
    }, 4000);
}

/**
 * スマホ連携（docs/MOBILE.md §2）：入れる・切る、スマホを追加（QR）、つないだスマホの一覧。
 * QR は 10 分・1 回だけ使える。人に見せない（読んだ人がこのパソコンの資料を見られる）
 */
async function renderMobile(box, st = null, pair = null) {
  if (!liveBox(box)) return;
  const s = st ?? (await api['mobile.status']());
  box = liveBox(box);
  if (!box) return;
  if (s?.error) return void (box.textContent = s.error);
  const addr =
    s.enabled && s.hosts.length ? s.hosts.map((h) => `<code>http://${esc(h)}:${s.port}/m/</code>`).join('　') : '';
  const devices = s.devices.length
    ? `<ul class="mobile-devices">${s.devices
        .map(
          (d) =>
            `<li><strong>${esc(d.name)}</strong> <span class="muted">つないだ日 ${esc(fmtDate(d.created))}・最後に使った日 ${esc(fmtDate(d.lastSeen))}${d.ip ? `（${esc(d.ip)} から）` : ''}</span> <button type="button" class="btn btn--small btn--quiet" data-mobile-rename="${esc(d.id)}" data-name="${esc(d.name)}">名前</button><button type="button" class="btn btn--small btn--quiet" data-mobile-remove="${esc(d.id)}">外す</button></li>`
        )
        .join('')}</ul>`
    : '<p class="muted">つないだスマホはまだありません。</p>';
  box.innerHTML = `
    <p class="muted">同じ Wi-Fi のスマホで使えます。</p>
    <label style="display:block"><input type="checkbox" data-mobile-on ${s.enabled ? 'checked' : ''}> スマホとつなぐ</label>
    ${
      s.enabled
        ? `${addr ? `<p class="muted">アドレス：${addr}</p>` : '<p class="muted">Wi-Fi などのネットワークにつながっていません。</p>'}
      <div class="about__row"><button type="button" class="btn btn--small" data-mobile-pair ${s.hosts.length ? '' : 'disabled'}>スマホを追加</button></div>
      ${
        pair
          ? `<div class="mobile-qr"><div class="mobile-qr__code">${pair.svg}</div><p>スマホのカメラでこの QR を読み、開いたページをホーム画面に追加してください。追加した「パレットノート」から開き、もう一度この QR を読むとつながります（10 分間・1 回だけ使えます）。<br><strong>QR は人に見せないでください</strong>（読んだ人がこのパソコンの資料を見られます）。<br>初めて開くと「この接続ではプライバシーが保護されません」などと出ます。このパソコンが作った証明書のためです。「詳細を表示」→「このWebサイトを閲覧」（Android は「詳細設定」→「アクセスする」）で進んでください。</p></div>`
          : ''
      }
      ${devices}
      <p class="muted">つながらないときは、家の Wi-Fi で試してください（大学の Wi-Fi は端末どうしがつながらないことが多い）。</p>`
        : devices
    }`;
  box.querySelector('[data-mobile-on]').onchange = async (e) => {
    const r = await api['mobile.enable']({on: e.target.checked});
    if (r?.error) toast(r.error, {error: true});
    renderMobile(box, r?.error ? null : r);
  };
  const pairBtn = box.querySelector('[data-mobile-pair]');
  if (pairBtn)
    pairBtn.onclick = async () => {
      const r = await api['mobile.pair']({host: s.hosts[0]});
      if (r?.error) return toast(r.error, {error: true});
      renderMobile(box, s, r);
      // 10 分たったら QR を消す。つながったら一覧に出す（開いている間、ときどき確かめる）
      const until = Date.now() + r.expiresIn;
      const before = s.devices.length;
      const tick = setInterval(async () => {
        if (!box.isConnected) return clearInterval(tick);
        const now = await api['mobile.status']();
        if (now?.error) return;
        if (now.devices.length > before || Date.now() > until) {
          clearInterval(tick);
          if (now.devices.length > before) toast(`${now.devices.at(-1).name} とつながりました`);
          renderMobile(box, now);
        }
      }, 2000);
    };
  for (const b of box.querySelectorAll('[data-mobile-remove]'))
    b.onclick = async () => {
      const ok = await confirmDialog(
        'このスマホを外しますか？ 外したスマホからは何もできなくなります。もう一度使うときは QR を読み直します。',
        {ok: '外す', danger: true}
      );
      if (!ok) return;
      const r = await api['mobile.remove']({deviceId: b.dataset.mobileRemove});
      if (r?.error) return toast(r.error, {error: true});
      renderMobile(box, r);
    };
  for (const b of box.querySelectorAll('[data-mobile-rename]'))
    b.onclick = async () => {
      const li = b.closest('li');
      li.innerHTML = `<input class="input" maxlength="40" value="${esc(b.dataset.name)}" aria-label="スマホの名前"> <button type="button" class="btn btn--small">決める</button>`;
      const input = li.querySelector('input');
      input.focus();
      const done = async () => {
        const r = await api['mobile.rename']({deviceId: b.dataset.mobileRename, name: input.value});
        if (r?.error) return toast(r.error, {error: true});
        renderMobile(box, r);
      };
      li.querySelector('button').onclick = done;
      input.onkeydown = (e) => e.key === 'Enter' && done();
    };
}

/** 同期の記録：最近の同期ごとに、入った資料と、失敗・知らせ（何が取れて、何が取れなかったかを見られるように） */
async function renderSyncHistory(box) {
  if (!box?.isConnected) return;
  const r = await api['sync.history']();
  if (!box.isConnected) return;
  if (r?.error) return void (box.textContent = r.error);
  if (!r.runs.length) return void (box.innerHTML = '<p class="muted">まだ同期していません。</p>');
  const when = (iso) => new Date(iso).toLocaleString('ja-JP', {dateStyle: 'short', timeStyle: 'short'});
  const KIND = {initial: '初回', manual: '手動', course: '授業ごと', full: '自動', 'class-start': '授業の前'};
  box.innerHTML = `<p class="muted">最近 ${r.runs.length} 回分です。押すと、入った資料と、取れなかったものが出ます。</p><ul class="sync-log">${r.runs
    .map((run, i) => {
      const bad = run.events.filter((e) => e.level === 'error').length;
      const warn = run.events.length - bad;
      const sum = [
        `資料 ${run.materials} 件`,
        ...(bad ? [`<span class="error-text">失敗 ${bad} 件</span>`] : []),
        ...(warn ? [`知らせ ${warn} 件`] : [])
      ].join('・');
      const saved = run.saved.length
        ? `<h4>入った資料</h4><ul>${run.saved.map((s) => `<li>${esc(s.name)} <span class="muted">${esc(s.course)}${s.round ? `・第${s.round}回` : ''}</span></li>`).join('')}</ul>${run.materials > run.saved.length ? `<p class="muted">ほか ${run.materials - run.saved.length} 件</p>` : ''}`
        : '<p class="muted">新しい資料はありませんでした。</p>';
      const events = run.events.length
        ? `<h4>取れなかったもの・知らせ</h4><ul>${run.events.map((e) => `<li class="${e.level === 'error' ? 'error-text' : ''}">${e.course ? `<strong>${esc(e.course)}</strong>：` : ''}${esc(e.message)}</li>`).join('')}</ul>`
        : '';
      return `<li><details ${i === 0 && (bad || warn) ? 'open' : ''}><summary><span class="sync-log__when">${esc(when(run.finished_at))}</span><span class="muted">${esc(KIND[run.kind] ?? run.kind)}</span><span>${sum}</span></summary><div class="sync-log__body">${saved}${events}</div></details></li>`;
    })
    .join('')}</ul>`;
}

/**
 * 同期（docs/SYNC.md §18・§19）：メールアドレスと合言葉でログインする・ログアウト。ログインしたら自動でそろう。データと資料を暗号化して
 * 同期のサーバーに置く（鍵はあなたの端末だけ）
 */
async function renderCloud(box, st = null) {
  if (!liveBox(box)) return;
  const s = st ?? (await api['cloud.status']());
  box = liveBox(box);
  if (!box) return;
  if (s?.error) return void (box.textContent = s.error);
  if (!s.ready) {
    box.innerHTML = '<p class="muted">同期は準備中です。</p>';
    return;
  }
  if (s.ipad) return renderIpadCloud(box, s);
  // 止めているとき（取り込むか選ぶ）は、その案内だけ出す。送れなかったわけは、ほかのときだけ出す
  const failed = s.last && !s.last.ok && !s.last.ipad && !s.last.other ? s.last.message : null;
  box.innerHTML = s.linked
    ? `<p><strong>${esc(s.email ?? '')}</strong> で同期しています。</p>
      ${failed ? `<p class="error-text">${esc(failed)}</p>` : ''}
      <p class="muted" data-cloud-usage></p>
      ${
        s.locked
          ? '<p class="error-text">このアカウントの鍵は、別の合言葉で守られています（前の版で決めたもの）。その合言葉を入れてください。</p><div class="about__row"><button type="button" class="btn btn--small" data-cloud="unlock">合言葉を入れる…</button></div>'
          : ''
      }
      ${
        s.last?.ipad
          ? s.last.kind === 'safe'
            ? '<p>iPad で書いたものが届いています（取り込んでも、このパソコンのものは消えません）。</p><div class="about__row"><button type="button" class="btn btn--small" data-cloud="adoptIpad">取り込む…</button></div>'
            : '<p>サーバーに iPad のデータがあります。どちらを残すか選んでください。</p><div class="about__row"><button type="button" class="btn btn--small" data-cloud="adoptIpad">iPad のデータを取り込む…</button><button type="button" class="btn btn--small btn--quiet" data-cloud="replace">このパソコンのデータで置き換える…</button></div>'
          : ''
      }
      ${
        s.last?.other
          ? '<p>サーバーに、ほかのパソコンのデータがあります。どちらを残すか選んでください。</p><div class="about__row"><button type="button" class="btn btn--small" data-cloud="adoptDrive">サーバーのデータを取り込む…</button><button type="button" class="btn btn--small btn--quiet" data-cloud="replace">このパソコンのデータで置き換える…</button></div>'
          : ''
      }
      <div class="about__row"><button type="button" class="btn btn--small btn--quiet" data-cloud="unlink">ログアウト</button><button type="button" class="btn btn--small btn--danger btn--quiet" data-cloud="deleteAccount">アカウントを消す…</button></div>`
    : `${CLOUD_INTRO}<div class="about__row"><button type="button" class="btn btn--small" data-cloud="link">ログイン・アカウントを作る…</button></div>`;
  if (s.busy) setTimeout(() => box.isConnected && renderCloud(box), 2000); // 送り終わるまで見直す
  if (s.linked) showUsage(box);
  liteFor(s);
  for (const b of box.querySelectorAll('[data-cloud]'))
    b.onclick = async () => {
      const what = b.dataset.cloud;
      if (
        what === 'unlink' &&
        !(await confirmDialog(
          'ログアウトしますか？ サーバーのデータは残ります（同じメールアドレスと合言葉でログインし直すと続きから使えます）。',
          {ok: 'ログアウト'}
        ))
      )
        return;
      if (what === 'link') return loginCloud(box);
      if (what === 'deleteAccount') return deleteAccount(box);
      if (what === 'unlock') return unlockCloud(box);
      if (what === 'adoptIpad') return adoptIpad(box);
      if (what === 'adoptDrive') return adoptIpad(box, {pc: true});
      if (
        what === 'replace' &&
        !(await confirmDialog(
          'サーバーのデータを、このパソコンのいまのデータで置き換えますか？ サーバーにあって、このパソコンにない資料・書き込み（iPad で書いたものも）は消えます（元に戻せません）。サーバーのデータを残したいときは、先に「取り込む」を選んでください。',
          {ok: '置き換える', danger: true}
        ))
      )
        return;
      b.disabled = true;
      const r = await api[`cloud.${what}`]();
      b.disabled = false;
      if (r?.error) {
        toast(r.error, {error: true});
        return renderCloud(box);
      }
      if (what === 'push' || what === 'replace')
        toast(r.skipped ? '変わったものはありませんでした' : `送りました（${r.uploaded} 件）`);
      renderCloud(box, r.status);
    };
}

/**
 * iPad のアプリの 設定 → データ（docs/SYNC.md §15・§18）：ログインする（アカウントを作る）→ 送る・読み込む。
 * 連携しなくても、この iPad だけで使える
 */
function renderIpadCloud(box, s) {
  const intro = `${CLOUD_INTRO}<p class="muted">ログインしなくても、この iPad だけで使えます。</p>`;
  const btn = (what, label, quiet = false) =>
    `<button type="button" class="btn btn--small${quiet ? ' btn--quiet' : ''}" data-icloud="${what}">${label}</button>`;
  const unlink = btn('unlink', 'ログアウト', true);
  const del = `<button type="button" class="btn btn--small btn--danger btn--quiet" data-icloud="deleteAccount">アカウントを消す…</button>`;
  const who = `<p><strong>${esc(s.email ?? '')}</strong> で同期しています。</p>`;
  if (!s.linked) box.innerHTML = `${intro}<div class="about__row">${btn('link', 'ログイン・アカウントを作る…')}</div>`;
  else if (s.locked)
    box.innerHTML = `${who}<p class="error-text">このアカウントの鍵は、別の合言葉で守られています（前の版で決めたもの）。その合言葉を入れてください。</p><div class="about__row">${btn('unlock', '合言葉を入れる…')}${unlink}</div>`;
  else {
    const failed = s.last && !s.last.ok && !s.last.conflict ? s.last.message : null;
    box.innerHTML = `${who}
      ${failed ? `<p class="error-text">${esc(failed)}</p>` : ''}
      <p class="muted" data-cloud-usage></p>
      ${
        s.last?.conflict
          ? `<p>パソコン（またはほかの iPad）でもデータが変わっています。どちらを残すか選んでください。</p><div class="about__row">${btn('pull', 'サーバーのものを読み込む…')}${btn('replace', 'この iPad のもので置き換える…', true)}</div>`
          : !s.pulled && !s.last
            ? `<div class="about__row">${btn('pull', 'サーバーのデータを読み込む…')}</div>`
            : ''
      }
      <div class="about__row">${unlink}${del}</div>`;
  }
  if (s.busy) setTimeout(() => box.isConnected && renderCloud(box), 2000);
  if (s.linked && !s.locked) showUsage(box);
  liteFor(s);
  const passphrase = async (label) => {
    const p = await promptDialog(label, {type: 'password', maxlength: 200});
    return p == null ? null : p;
  };
  const pull = async ({ask = true} = {}) => {
    if (
      ask &&
      !(await confirmDialog(
        'サーバーのデータ（パソコン・ほかの iPad で書いたもの）を、この iPad に読み込みますか？ この iPad のいまのデータは、読み込んだデータに置き換わります（この iPad で書いて、まだ送っていないものは消えます）。',
        {ok: '読み込む', danger: true}
      ))
    )
      return renderCloud(box);
    toast('サーバーから読み込んでいます…（資料が多いと時間がかかります）');
    const r = await api['cloud.pull']();
    if (r?.error) {
      toast(r.error, {error: true});
      return renderCloud(box);
    }
    location.reload(); // 読み込んだデータで開き直す
  };
  for (const b of box.querySelectorAll('[data-icloud]'))
    b.onclick = async () => {
      const what = b.dataset.icloud;
      b.disabled = true;
      let r = null;
      if (what === 'link') {
        const l = await loginCloud(box, {render: false});
        if (!l) return renderCloud(box);
        if (l.needPassphrase) return unlockIpad();
        // サーバーにデータがある（パソコン・ほかの iPad が送った）：読み込むか聞く
        if (l.hasData && !l.created)
          if (
            await confirmDialog(
              'ログインしました。サーバーのデータ（パソコン・ほかの iPad で書いたもの）を、この iPad に読み込みますか？ この iPad のいまのデータは、読み込んだデータに置き換わります。',
              {ok: '読み込む', cancel: 'あとで'}
            )
          )
            return pull({ask: false});
        return renderCloud(box, l.status);
      } else if (what === 'unlock') return unlockIpad();
      else if (what === 'deleteAccount') return deleteAccount(box);
      else if (what === 'pull') return pull();
      else if (what === 'unlink') {
        if (
          !(await confirmDialog(
            'ログアウトしますか？ この iPad のデータはそのまま残り、この iPad だけで使えます（同じメールアドレスと合言葉でログインし直すと続きから送れます）。',
            {ok: 'ログアウト'}
          ))
        )
          return renderCloud(box);
        r = await api['cloud.unlink']();
      } else if (what === 'replace') {
        if (
          !(await confirmDialog(
            'サーバーのデータを、この iPad のデータで置き換えますか？ この iPad で読み込んだあとにパソコン（またはほかの iPad）で書いたものは消えます（パソコンでは、いまのデータを before-restore として残します）。',
            {ok: '置き換える', danger: true}
          ))
        )
          return renderCloud(box);
        r = await api['cloud.replace']();
      } else if (what === 'push') r = await api['cloud.push']();
      if (r?.error) toast(r.error, {error: true});
      else if (what === 'push' || what === 'replace')
        toast(r.skipped ? '変わったものはありませんでした' : `送りました（${r.uploaded} 件）`);
      renderCloud(box, r?.status ?? null);
    };
  // 鍵の合言葉を入れる → サーバーのデータを読み込むか聞く
  async function unlockIpad() {
    const p = await passphrase('合言葉を入れてください（パソコン・ほかの iPad で決めたもの）');
    if (p == null) return renderCloud(box);
    toast('合言葉を確かめています…（少しかかります）');
    const r = await api['cloud.unlock']({passphrase: p});
    if (r?.error) {
      toast(r.error, {error: true});
      return renderCloud(box);
    }
    if (
      await confirmDialog(
        '合言葉が合いました。サーバーのデータ（パソコン・ほかの iPad で書いたもの）を、この iPad に読み込みますか？ この iPad のいまのデータは、読み込んだデータに置き換わります。',
        {ok: '読み込む', cancel: 'あとで'}
      )
    )
      return pull({ask: false});
    renderCloud(box, r.status);
  }
}

/** iPad のデータを、このパソコンに取り込む（docs/SYNC.md §12）。データベースは開き直したときに入れ替わる */
async function adoptIpad(box, {pc = false} = {}) {
  const ok = await confirmDialog(
    pc
      ? 'サーバーのデータ（授業・ノート・資料・書き込み）を、このパソコンに取り込みます。このパソコンのいまのデータはサーバーのデータに置き換わります（いまのものは before-restore として残します）。資料は「資料の保存先」に置きます。LMS のログインは、このパソコンでやり直してください。続けますか？'
      : 'iPad で書いたデータ（授業・ノート・資料・書き込み）を、このパソコンに取り込みます。このパソコンのいまのデータは iPad のデータに置き換わります（いまのものは before-restore として残します）。資料は「資料の保存先」に置きます。保存先・同期のログイン・フォルダの見張りなど、このパソコンの設定はそのまま残します。続けますか？',
    {ok: '取り込む', danger: true}
  );
  if (!ok) return;
  toast(pc ? 'サーバーからデータを読み込んでいます…' : 'サーバーから iPad のデータを読み込んでいます…');
  const r = await api['cloud.adoptIpad']();
  if (r?.error) {
    toast(r.error, {error: true});
    return renderCloud(box);
  }
  if (
    await confirmDialog(
      `取り込む準備ができました（資料 ${r.materials} 件）。アプリを開き直すと入れ替わり、そのあとはこのパソコンからサーバーへ送ります。いま開き直しますか？`,
      {ok: '開き直す'}
    )
  )
    await api['app.relaunch']();
  else toast('次にアプリを開いたときに入れ替わります', {untilNavigate: true});
}

/** 同期の説明（パソコン・iPad で同じ） */
const CLOUD_INTRO =
  '<p class="muted">ログインすると、パソコンと iPad で同じデータが自動でそろいます（暗号化して送り、中身はあなたの端末でしか読めません）。</p>';

/** 同期のログイン・ログアウトに合わせて「プラン」の欄を出し直す（同じなら何もしない） */
function liteFor(s) {
  const box = document.querySelector('[data-v="lite"]');
  const key = s.linked ? (s.email ?? 'linked') : '';
  if (!box || box.dataset.account === key) return;
  box.dataset.account = key;
  renderLite(box);
}

/** 使っている量を出す（サーバーに聞く。つながらなければ出さない）。「プラン」の欄があれば、そちらに出す */
async function showUsage(box) {
  if (state.data?.lite) return;
  const el = box.querySelector('[data-cloud-usage]');
  if (!el) return;
  const u = await api['cloud.usage']().catch(() => null);
  if (!u || u.error || !el.isConnected) return;
  const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${Math.max(0.1, n / 1e6).toFixed(1)} MB`);
  el.textContent = `使っている量：${mb(u.used)} / ${mb(u.quota)}（${u.paid ? '有料版' : '無料版'}）`;
}

/**
 * ログインする（なければアカウントを作る）。メールアドレスと合言葉を聞く。
 * 戻り：cloud.link の答え（やめた・失敗したら null）。render：終わったら出し直す
 */
async function loginCloud(box, {render = true} = {}) {
  const done = (r) => {
    if (render) renderCloud(box, r?.status ?? null);
    return r;
  };
  const email = await promptDialog('メールアドレス', {type: 'email', maxlength: 254, placeholder: 'you@example.com'});
  if (email == null) return done(null);
  const p = await promptDialog('合言葉（パソコン・iPad で同じもの）', {type: 'password', maxlength: 200});
  if (p == null) return done(null);
  toast('確かめています…（少しかかります）');
  let r = await api['cloud.link']({email, passphrase: p});
  if (r?.error) {
    toast(r.error, {error: true});
    return done(null);
  }
  if (r.unknown) {
    const ok = await confirmDialog(
      `${r.email} のアカウントはまだありません。このメールアドレスと、いま入れた合言葉で新しく作りますか？ 合言葉はどこにも保存しません。忘れると、サーバーのデータは誰にも開けなくなります（端末のデータはそのまま使えます）。メールアドレスの打ち間違いにも気をつけてください。`,
      {ok: '作る'}
    );
    if (!ok) return done(null);
    const p2 = await promptDialog('確かめのため、合言葉をもう一度入れてください', {type: 'password', maxlength: 200});
    if (p2 == null) return done(null);
    if (p2 !== p) {
      toast('2 回入れた合言葉が違います', {error: true});
      return done(null);
    }
    toast('アカウントを作っています…');
    r = await api['cloud.link']({email, passphrase: p, create: true});
    if (r?.error) {
      toast(r.error, {error: true});
      return done(null);
    }
  }
  if (r.needPassphrase) {
    if (render) unlockCloud(box);
    return r;
  }
  if (r.conflict) {
    const wipe = await confirmDialog(
      'サーバーに、別の鍵で暗号化したこのアプリのデータがあります。消して作り直しますか？ 消さないと、このパソコンからは送れません。',
      {ok: '消して作り直す', danger: true}
    );
    if (wipe) {
      const w = await api['cloud.wipe']();
      if (w?.error) toast(w.error, {error: true});
      else api['cloud.push']().then(() => renderCloud(box));
    }
  }
  toast(r.created ? 'アカウントを作りました' : 'ログインしました');
  return done(r);
}

/** アカウントを消す（サーバーに置いたものもすべて消える） */
async function deleteAccount(box) {
  const note = state.data?.lite ? await liteDeleteNote() : '';
  const ok = await confirmDialog(
    `${note}同期のアカウントを消しますか？ サーバーに置いたデータ（暗号化したもの）も、すべて消えます（元に戻せません）。この端末のデータはそのまま残ります。`,
    {ok: 'アカウントを消す', danger: true}
  );
  if (!ok) return renderCloud(box);
  const r = await api['cloud.deleteAccount']();
  if (r?.error) toast(r.error, {error: true});
  else toast('アカウントを消しました');
  renderCloud(box, r?.status ?? null);
}

/** 合言葉を入れて、サーバーの鍵をこのパソコンで使う */
async function unlockCloud(box) {
  const p = await promptDialog('鍵の合言葉を入れてください（前に決めたもの）', {type: 'password', maxlength: 200});
  if (p == null) return renderCloud(box);
  toast('合言葉を確かめています…');
  const r = await api['cloud.unlock']({passphrase: p});
  if (r?.error) {
    toast(r.error, {error: true});
    return renderCloud(box);
  }
  toast('合言葉が合いました。このパソコンからも送ります');
  renderCloud(box, r.status);
}

function bind() {
  const $ = (id) => document.getElementById(id);
  renderMobile(document.querySelector('[data-v="mobile"]'));
  renderPlan(document.querySelector('[data-v="plan"]'));
  renderCloud(document.querySelector('[data-v="cloud"]'));
  renderSyncHistory(document.querySelector('[data-v="sync-history"]'));
  // ホームの「記録」から来た：同期の記録まで送る
  if (/[?&]show=history/.test(location.hash)) $('st-history')?.scrollIntoView({block: 'start'});
  for (const b of document.querySelectorAll('[data-backup]'))
    b.onclick = async () => {
      const what = b.dataset.backup;
      if (what === 'export') {
        const r = await api['backup.export']();
        if (r?.error) return toast(r.error, {error: true});
        if (r?.ok) toast('バックアップを書き出しました');
      } else if (what === 'dir') await api['backup.openDir']();
      else if (what === 'import') {
        if (
          !(await confirmDialog(
            'バックアップを読み込むと、いまのデータはそのファイルの中身に置き換わります（いまのものは before-restore として残します）。続けますか？',
            {ok: 'ファイルを選ぶ', danger: true}
          ))
        )
          return;
        const r = await api['backup.import']();
        if (r?.error) return toast(r.error, {error: true});
        if (!r?.ok) return;
        if (
          await confirmDialog('読み込む準備ができました。アプリを開き直すと入れ替わります。いま開き直しますか？', {
            ok: '開き直す'
          })
        )
          await api['app.relaunch']();
        else toast('次にアプリを開いたときに入れ替わります', {untilNavigate: true});
      }
    };
  const qset = document.querySelector('[data-quiz-setkey]');
  if (qset)
    qset.onclick = async () => {
      const st = document.querySelector('[data-qz-state]')?.dataset ?? {};
      if (!(st.engine === 'api' && st.agreed) && !$('qz-consent')?.checked)
        return toast('「送る内容に同意する」にチェックを入れてください', {error: true});
      qset.disabled = true;
      qset.textContent = '確かめています…';
      const r = await api['quiz.setKey']({apiKey: $('qz-key').value, consent: true});
      qset.disabled = false;
      qset.textContent = '確かめて保存';
      if (r?.error) return toast(r.error, {error: true});
      $('qz-key').value = '';
      reload();
    };
  // クイズを作る AI：選ぶと、API キーの欄（API キーを選んだときだけ）と「使う」を出し分ける
  const engines = [...document.querySelectorAll('input[name="qz-engine"]')];
  const syncEngine = () => {
    const pick = engines.find((x) => x.checked)?.value;
    const st = document.querySelector('[data-qz-state]')?.dataset ?? {};
    const same = pick === st.engine;
    const box = document.querySelector('[data-qz-api]');
    if (box) box.hidden = pick !== 'api';
    // 今の AI に同意済みなら同意の欄は畳んだまま。別の AI を選んだら、その送り先への同意を取る
    const agree = document.querySelector('[data-qz-consent]');
    if (agree) agree.hidden = same && !!st.agreed;
    const agreed = document.querySelector('[data-qz-agreed]');
    if (agreed) agreed.hidden = !same;
    // 「この AI を使う」：API キーがまだなら「保存」で始めるので出さない。今の AI がもう使えるなら出さない
    const use = document.querySelector('[data-qz-use]');
    if (use)
      use.hidden =
        (pick === 'api' && !document.querySelector('[data-quiz-removekey]')) || (same && !!st.agreed && !!st.ready);
  };
  engines.forEach((x) => x.addEventListener('change', syncEngine));
  const qeng = document.querySelector('[data-quiz-engine]');
  if (qeng)
    qeng.onclick = async () => {
      const engine = engines.find((x) => x.checked)?.value;
      if (!engine) return;
      const st = document.querySelector('[data-qz-state]')?.dataset ?? {};
      const already = engine === st.engine && !!st.agreed;
      if (!already && !$('qz-consent')?.checked)
        return toast('「送る内容に同意する」にチェックを入れてください', {error: true});
      const r = await api['quiz.setEngine']({engine, consent: true});
      if (r?.error) return toast(r.error, {error: true});
      reload();
    };
  const qdet = document.querySelector('[data-quiz-detect]');
  const detectCli = async () => {
    cliDetected = true;
    if (qdet) {
      qdet.disabled = true;
      qdet.textContent = '探しています…';
    }
    const r = await api['quiz.detectCli']();
    if (r?.error) toast(r.error, {error: true});
    reload();
    return r;
  };
  if (qdet)
    qdet.onclick = async () => {
      const r = await detectCli();
      if (r && !r.error) {
        const names = [r['claude-code'] && 'Claude Code', r.codex && 'Codex'].filter(Boolean);
        toast(names.length ? `${names.join('・')} が見つかりました` : 'Claude Code・Codex は見つかりませんでした');
      }
    };
  // 設定を開いて最初に、このパソコンの Claude Code・Codex を探す（アプリを開いているあいだ 1 回）
  if (qdet && !cliDetected) detectCli();
  const qrm = document.querySelector('[data-quiz-removekey]');
  if (qrm)
    qrm.onclick = async () => {
      if (!(await confirmDialog('API キーを消しますか？（作った問題と記録は残ります）', {ok: '消す', danger: true})))
        return;
      await api['quiz.removeKey']();
      reload();
    };
  const qsave = document.querySelector('[data-quiz-save]');
  if (qsave)
    qsave.onclick = async () => {
      // iPad には問題の数の欄がない（AI ペン・質問だけ）
      const mix = $('qz-mix-choice')
        ? Object.fromEntries(Object.keys(TYPE_NAMES).map((t) => [t, Number($(`qz-mix-${t}`).value) || 0]))
        : undefined;
      const r = await api['quiz.settings']({
        patch: {
          model: $('qz-model').value,
          ...(mix ? {mix} : {}),
          ...($('qz-perday') ? {perDay: Number($('qz-perday').value)} : {}),
          perMonthUsd: Number($('qz-permonth').value)
        }
      });
      if (r?.error) return toast(r.error, {error: true});
      reload();
    };
  $('pen-web')?.addEventListener('change', async (e) => {
    const r = await api['ai.penSettings']({web: e.target.checked});
    if (r?.error) toast(r.error, {error: true});
  });
  const save = async (patch) => {
    const r = await api['settings.update']({patch});
    if (r?.error) toast(r.error, {error: true});
    else reload();
  };
  $('st-time')?.addEventListener('change', (e) => save({syncTime: e.target.value}));
  $('st-every')?.addEventListener('change', (e) => save({everyHours: Number(e.target.value)}));
  $('st-class')?.addEventListener('change', (e) => save({classStart: e.target.checked}));
  $('st-notify')?.addEventListener('change', (e) => save({notifications: e.target.checked}));
  $('st-study')?.addEventListener('change', (e) => save({studyTime: e.target.checked}));
  $('st-login')?.addEventListener('change', (e) => save({openAtLogin: e.target.checked}));
  $('st-theme')?.addEventListener('change', (e) => save({theme: e.target.value}));
  $('st-role')?.addEventListener('change', (e) => e.target.value && save({role: e.target.value}));
  document
    .querySelectorAll('[data-st-use]')
    .forEach((c) =>
      c.addEventListener('change', () =>
        save({uses: [...document.querySelectorAll('[data-st-use]:checked')].map((x) => x.dataset.stUse)})
      )
    );
  // 大学：一覧から選んだら学校コードで、名前だけなら名前で保存する（university-pick.js）
  $('st-profile')?.addEventListener('univ-change', (e) =>
    save(e.detail.code ? {universityCode: e.detail.code} : {university: e.detail.name})
  );
  $('st-univ-url')?.addEventListener('change', (e) => save({universityUrl: e.target.value}));
  $('st-catalog')?.addEventListener('change', (e) => save({catalogShare: e.target.checked}));
  // 授業資料の自動取り込み（v0.17.0）
  $('st-import-on')?.addEventListener('change', async (e) => {
    const on = e.target.checked;
    await save({importEnabled: on});
    if (on) await scanDownloads(); // オンにしたら、すでにダウンロードしたもの（今学期の期間）も探す
  });
  $('st-import-scan')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    await scanDownloads().finally(() => (e.target.disabled = false));
    reload();
  });
  document
    .querySelectorAll('input[name=st-import-mode]')
    .forEach((r) => r.addEventListener('change', () => save({importMode: r.value})));
  $('st-import-site-add')?.addEventListener('click', () => {
    const v = $('st-import-site').value.trim();
    if (v) save({importSiteAdd: v});
  });
  $('st-teams-site-add')?.addEventListener('click', () => {
    const v = $('st-teams-site').value.trim();
    if (v) save({teamsSiteAdd: v});
  });
  document
    .querySelectorAll('[data-import-site-remove]')
    .forEach((b) => b.addEventListener('click', () => save({importSiteRemove: b.dataset.importSiteRemove})));
  document.querySelectorAll('[data-login]').forEach((b) =>
    b.addEventListener('click', async () => {
      b.disabled = true;
      // アプリの中でログインするレシピ（login.inApp）だけ「ログインしています…」。manabo は窓を開く
      b.textContent = b.dataset.inApp ? 'ログインしています…' : 'ログイン窓を開いています…';
      const r = await api['connection.login']({connectionId: b.dataset.login, mode: 'visible'});
      toast(r?.ok ? 'ログインしました' : r?.message || r?.error || 'ログインできませんでした', {error: !r?.ok});
      reload();
    })
  );
  document.querySelectorAll('[data-show-course]').forEach((b) =>
    b.addEventListener('click', async () => {
      const r = await api['course.update']({
        courseId: b.dataset.showCourse,
        patch: {hidden: false, sync_enabled: true}
      });
      if (r?.error) toast(r.error, {error: true});
      else reload();
    })
  );
  // ID とパスワードの欄に、前に入れた ID と「保存したパスワードを使う」を入れておく（v0.18.10）
  document.querySelectorAll('[data-form]').forEach((f) => {
    const cid = f.dataset.form;
    api['connection.savedLogin']({connectionId: cid}).then((r) => {
      const u = $(`st-user-${cid}`),
        p = $(`st-pass-${cid}`);
      if (!r || r.error || !u || u.value) return;
      u.value = r.user ?? '';
      if (r.hasPassword && p) p.placeholder = 'パスワード（保存したものを使います。変えるときだけ入れる）';
    });
  });
  document.querySelectorAll('[data-save-pass]').forEach((b) =>
    b.addEventListener('click', async () => {
      const cid = b.dataset.savePass;
      const r = await api['connection.savePassword']({
        connectionId: cid,
        user: $(`st-user-${cid}`).value,
        password: $(`st-pass-${cid}`).value
      });
      if (r?.error) return toast(r.error, {error: true});
      $(`st-pass-${cid}`).value = '';
      reload();
    })
  );
  document.querySelectorAll('[data-forget-pass]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (
        !(await confirmDialog(
          '自動ログインをやめますか？ 保存した ID とパスワードを消します（資料と注釈は残ります。次の同期からはログインの窓が出ます）',
          {ok: 'やめる（消す）', danger: true}
        ))
      )
        return;
      const r = await api['connection.forgetPassword']({connectionId: b.dataset.forgetPass});
      if (r?.error) return toast(r.error, {error: true});
      reload();
    })
  );
  document.querySelectorAll('[data-remove-conn]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!(await confirmDialog('この接続を消しますか？ 授業・資料・注釈は残ります。', {ok: '消す', danger: true})))
        return;
      const r = await api['connection.remove']({connectionId: b.dataset.removeConn});
      if (r?.error) toast(r.error, {error: true});
      else toast('接続を消しました');
      reload();
    })
  );
}
