// Palette AI（AI ペン。v0.39.0）：資料の上を AI ペンで囲んだ・線を引いた所について、AI に質問する。
// 根拠の順番は ①資料（囲んだ所・そのページと前後のページの本文）②一般的な知識 ③ウェブ検索（資料と一般知識で足りないときだけ）。
// 送るのは、資料の名前・ページ番号・囲んだ所の文字と絵（手書き・図・式も読めるように）、前後のページの本文（ID などを消したもの）、
// 本人の質問とそれまでのやりとり。client は generate.js と同じ形（Anthropic の client か、cli.js の Claude Code・Codex）。
// Claude Code・Codex は道具（ウェブ検索）と絵を渡せないので、文字だけで聞き、答えは構造化出力の {answer} で受け取る
import {BETAS, costOf} from './generate.js';
import {scrub} from './extract.js';

/** ウェブ検索の道具（資料と一般知識で足りないときだけ使う。1 回の質問で 3 回まで） */
export const WEB_SEARCH = {type: 'web_search_20260318', name: 'web_search', max_uses: 3};
/** ウェブ検索 1 回の費用（ドル。1,000 回で 10 ドル） */
export const SEARCH_USD = 0.01;
/** 一般知識の部分に付ける印（画面で「一般的な説明」の札にする） */
export const GENERAL = '［一般］';
/** 送る量の上限 */
export const LIMITS = {selection: 2000, page: 4000, near: 6000, question: 500, history: 6, image: 1_500_000};
const MAX_RESUME = 3; // ウェブ検索が長くなって止まった（pause_turn）ときに続けさせる回数

const err = (code, message) => Object.assign(new Error(message), {code});

export const PALETTE_SYSTEM = `あなたは大学生向け電子ノート「パレットノート」の学習アシスタント「Palette AI」です。
学生が授業資料の一部を AI ペンで囲んだ（または線を引いた）ので、その部分について日本語で解説し、質問に答えます。

## 根拠の順番（必ず守る）
1. 資料：囲んだ部分と、渡されたページの本文をいちばんの根拠にする。資料の言葉づかい・定義・記号を優先し、資料と食い違う説明はしない。資料から言えることには（p.ページ番号）を付ける。
2. 一般的な知識：資料だけでは説明が足りないときに補う。補った文の頭には「${GENERAL}」と付け、資料の説明と区別する。
3. ウェブ検索：資料と一般的な知識で答えられないとき（最新の数値・出来事・固有名詞の確認など）だけ使う。検索で得たことは、どのサイトの情報かが分かるように書く。資料で答えられる質問では検索しない。

## 答え方
- 結論を先に、短く分かりやすく（ふつうは 3〜8 文。必要なら箇条書き「- 」）。強調は **語** だけを使い、見出しや表は使わない。
- 囲んだ部分が式・図・手書きなら、絵から読み取ったことを説明に使う。読み取れないところは、そう書く。
- 学生が自分で理解できるよう、用語の意味 → 仕組み・理由 → 例 の順を意識する。
- 試験の答えをそのまま書かせるような丸写し用の文章は作らず、理解を助ける説明にする。
- 分からないこと・自信がないことは、そう書く。作り話をしない。
- 学籍番号・個人名は書かない。`;

/** Claude Code・Codex のときの答えの形 */
export const PALETTE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answer'],
  properties: {answer: {type: 'string'}}
};

const cut = (s, n) => {
  const t = String(s ?? '').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** 前後のページの本文（[p.n] 付き。囲んだページに近い順に、上限まで） */
export function nearText(pages, at) {
  const list = (Array.isArray(pages) ? pages : [])
    .map((p) => ({page: Number(p?.page), t: scrub(String(p?.text ?? '')).trim()}))
    .filter((p) => Number.isInteger(p.page) && p.t)
    .sort((a, b) => Math.abs(a.page - at) - Math.abs(b.page - at) || a.page - b.page);
  const out = [];
  let size = 0;
  for (const p of list) {
    const t = cut(p.t, LIMITS.page);
    if (size + t.length > LIMITS.near) continue;
    out.push({page: p.page, t});
    size += t.length;
  }
  return out
    .sort((a, b) => a.page - b.page)
    .map((p) => `[p.${p.page}] ${p.t}`)
    .join('\n');
}

/** 送る本文（文字の部分）。囲んだ所・ページの本文・やりとり・質問 */
export function paletteText({material = '', page, mark = 'circle', selection = '', pages = [], history = [], text}) {
  const sel = scrub(cut(selection, LIMITS.selection));
  const near = nearText(pages, page);
  const how = mark === 'line' ? '線を引いた' : '囲んだ';
  const past = (Array.isArray(history) ? history : []).slice(-LIMITS.history);
  return [
    `## 資料\n${material ? `「${cut(material, 120)}」の ` : ''}p.${page}`,
    `## ${how}部分の文字\n${sel || '（文字を読み取れませんでした。添えた絵を見てください）'}`,
    near
      ? `## 資料の本文（${how}ページと前後）\n${near}`
      : '## 資料の本文\n（このページには文字の層がありません。手書きのノートなど）',
    past.length
      ? `## これまでのやりとり\n${past.map((h) => `質問：${cut(h.q, LIMITS.question)}\n答え：${cut(h.a, 1500)}`).join('\n\n')}`
      : '',
    `## 質問\n${cut(text, LIMITS.question)}`
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 絵（data:image/png;base64,…）を送る形に。形がおかしい・大きすぎるときは送らない */
export function imageBlock(image) {
  const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(image ?? ''));
  if (!m || m[2].length > LIMITS.image) return null;
  return {type: 'image', source: {type: 'base64', media_type: m[1], data: m[2]}};
}

/** 答えの中の（p.n）から、根拠にした資料のページ */
export function pagesCited(answer) {
  const out = new Set();
  for (const m of String(answer).matchAll(/p\.\s?(\d{1,4})(?:\s?[-–〜~]\s?(\d{1,4}))?/g)) {
    const a = Number(m[1]),
      b = Number(m[2] ?? m[1]);
    for (let i = a; i <= Math.min(b, a + 20); i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}

/** ウェブ検索で見たサイト（答えで引いたものを先に。同じ URL は 1 つ） */
export function webSources(content) {
  const cited = [];
  const seen = [];
  for (const b of content ?? []) {
    if (b.type === 'text')
      for (const c of b.citations ?? [])
        if (c.type === 'web_search_result_location' && c.url) cited.push({url: c.url, title: c.title ?? ''});
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content))
      for (const r of b.content)
        if (r.type === 'web_search_result' && r.url) seen.push({url: r.url, title: r.title ?? ''});
  }
  const out = [];
  const has = new Set();
  for (const s of [...cited.map((x) => ({...x, cited: true})), ...seen.map((x) => ({...x, cited: false}))]) {
    if (!/^https?:\/\//.test(s.url) || has.has(s.url)) continue;
    has.add(s.url);
    out.push({url: s.url, title: cut(s.title, 120), cited: s.cited});
  }
  return out.slice(0, 8);
}

/** 1 回の答えの費用（トークン＋ウェブ検索の回数） */
export function paletteCost(model, usage) {
  const searches = usage?.server_tool_use?.web_search_requests ?? 0;
  return costOf(model, usage ?? {}) + searches * SEARCH_USD;
}

const textOf = (content) =>
  (content ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();

/**
 * AI ペンで囲んだ所について質問する。戻りは {answer, pages, web: [{url, title, cited}], general, searched}
 * deps: {repo, client, log}。opts: {material, page, mark, selection, image, pages, history, text, model, cli, web, limits}
 * cli：Claude Code・Codex（道具と絵を渡せない）。web：ウェブ検索を使ってよい（cli なら使えない）
 */
export async function askPalette(deps, opts) {
  const {repo, client, log = () => {}} = deps;
  const {model, cli = false, web = true, limits = {perMonthUsd: 5}} = opts;
  const text = String(opts.text ?? '').trim();
  if (!text) throw err('quiz-empty', '質問を入れてください');
  const page = Number(opts.page);
  if (!Number.isInteger(page) || page < 1) throw err('quiz-page', 'ページが分かりません');
  if (repo.aiUsageSummary().monthUsd >= limits.perMonthUsd)
    throw err('limit-month', `今月の費用の上限（$${limits.perMonthUsd}）に達しました`);
  const body = paletteText({...opts, page, text});
  const img = cli ? null : imageBlock(opts.image);
  const messages = [{role: 'user', content: img ? [img, {type: 'text', text: body}] : body}];
  const params = {
    model,
    max_tokens: 8000,
    betas: BETAS,
    fallbacks: 'default',
    system: [{type: 'text', text: PALETTE_SYSTEM, cache_control: {type: 'ephemeral'}}],
    output_config: cli ? {format: {type: 'json_schema', schema: PALETTE_SCHEMA}, effort: 'low'} : {effort: 'low'},
    ...(cli || !web ? {} : {tools: [WEB_SEARCH]}),
    messages
  };
  // ウェブ検索が長くなると、途中で止まって（pause_turn）返ってくる。そのまま送り直すと続きから答える
  const content = [];
  let msg = null;
  let container = null;
  for (let i = 0; i <= MAX_RESUME; i++) {
    msg = await client.beta.messages.stream({...params, ...(container ? {container} : {})}).finalMessage();
    if (msg.container?.id) container = msg.container.id;
    repo.addAiUsage({model, usage: msg.usage ?? {}, cost: cli ? 0 : paletteCost(model, msg.usage), purpose: 'pen'});
    if (msg.stop_reason === 'refusal') throw err('refusal', 'この質問には答えられませんでした');
    content.push(...(msg.content ?? []));
    if (msg.stop_reason !== 'pause_turn') break;
    params.messages = [...params.messages, {role: 'assistant', content: msg.content}];
  }
  let answer;
  if (cli) {
    try {
      answer = String(JSON.parse(textOf(msg.content)).answer ?? '').trim();
    } catch {
      answer = '';
    }
  } else answer = textOf(content);
  if (!answer) throw err('quiz-bad-json', '答えを受け取れませんでした。もう一度聞いてください');
  const sites = webSources(content);
  const searched = content.some((b) => b.type === 'server_tool_use' && b.name === 'web_search');
  log(`[pen] Palette AI が答えました（p.${page}${searched ? '・ウェブ検索あり' : ''}）`);
  return {answer, pages: pagesCited(answer), web: sites, general: answer.includes(GENERAL), searched};
}
