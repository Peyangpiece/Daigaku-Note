// AI ペン（v0.39.0）：なぞりの判定・範囲の文字（shared/ai-mark.js）と、Palette AI への質問（main/quiz/palette.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerBlocks,
  markKind,
  markRegion,
  pageText,
  textInRegion,
  typicalHeight,
  cropScale
} from '../src/shared/ai-mark.js';
import {
  GENERAL,
  PALETTE_SYSTEM,
  SEARCH_USD,
  WEB_SEARCH,
  askPalette,
  pagesCited,
  paletteCost,
  paletteText,
  webSources
} from '../src/main/quiz/palette.js';
import {itemOf, stationeryState, KIND_OF, TOOL_TYPES} from '../src/shared/stationery.js';

const circle = (cx, cy, r, n = 24) =>
  Array.from({length: n + 1}, (_, i) => [
    cx + r * Math.cos((i / n) * 2 * Math.PI),
    cy + r * Math.sin((i / n) * 2 * Math.PI)
  ]);

test('なぞりの種類：始めと終わりが近い輪は囲み、横に引いた線は下線、短すぎるものは何もしない', () => {
  assert.equal(markKind(circle(100, 100, 40)), 'circle');
  assert.equal(
    markKind([
      [10, 100],
      [60, 101],
      [120, 99],
      [200, 102]
    ]),
    'line'
  );
  assert.equal(
    markKind([
      [10, 10],
      [14, 12]
    ]),
    null
  );
  assert.equal(markKind([]), null);
});

test('下線の範囲は線の上の 1 行半。ページの外にははみ出さない', () => {
  const r = markRegion(
    'line',
    [
      [20, 100],
      [200, 100]
    ],
    {lineH: 20, w: 150, h: 500}
  );
  assert.deepEqual(r, {left: 16, top: 70, right: 150, bottom: 106});
  const c = markRegion('circle', circle(50, 50, 30), {w: 1000, h: 1000});
  assert.ok(c.left < 21 && c.right > 79 && c.top < 21 && c.bottom > 79);
});

// viewport.transform：拡大 1、ページの高さ 800（PDF の y は下から上）
const VT = [1, 0, 0, -1, 0, 800];
// 「光合成は葉緑体で行われる」を左 100・下から 700（画面の y = 100）、字の高さ 10、1 字 10 の幅で
const ITEMS = [
  {str: '光合成は葉緑体で行われる', transform: [10, 0, 0, 10, 100, 700], width: 120, hasEOL: true},
  {str: '次の行', transform: [10, 0, 0, 10, 100, 680], width: 30, hasEOL: false}
];

test('範囲の中の文字：行の途中まで囲めば、その字だけ取る。行が変われば改行', () => {
  // 「葉緑体」（4〜6 字目：x = 140〜170）だけを囲む
  const only = textInRegion(ITEMS, VT, 1, (x, y) => x >= 140 && x <= 170 && y >= 85 && y <= 100);
  assert.equal(only, '葉緑体');
  const both = textInRegion(ITEMS, VT, 1, (x, y) => y >= 80 && y <= 125);
  assert.equal(both, '光合成は葉緑体で行われる\n次の行');
  assert.equal(
    textInRegion(ITEMS, VT, 1, () => false),
    ''
  );
});

test('ページの本文と字の高さの見当', () => {
  assert.equal(pageText(ITEMS), '光合成は葉緑体で行われる\n次の行');
  assert.equal(typicalHeight(ITEMS, VT), 10);
  assert.equal(typicalHeight([], VT, 16), 16);
});

test('切り抜く絵の倍率：長い辺が 1024 px を超えない。小さい所は 2 倍まで', () => {
  assert.equal(cropScale(100, 50), 2);
  assert.equal(cropScale(2048, 100), 0.5);
});

test('答えの書式：箇条書き・太字・［一般］の印・ページへ飛ぶ印', () => {
  const b = answerBlocks(
    '**光合成**は光のエネルギーで糖を作る（p.3）。\n- 葉緑体で行う(p.3・p.4)\n［一般］身近な例は植物の葉です'
  );
  assert.equal(b.length, 3);
  assert.deepEqual(b[0].parts, [
    {t: 'bold', v: '光合成'},
    {t: 'text', v: 'は光のエネルギーで糖を作る'},
    {t: 'page', v: 3},
    {t: 'text', v: '。'}
  ]);
  assert.equal(b[1].type, 'li');
  assert.deepEqual(
    b[1].parts.filter((x) => x.t === 'page').map((x) => x.v),
    [3, 4]
  );
  assert.equal(b[2].general, true);
  assert.equal(b[2].parts[0].v, '身近な例は植物の葉です');
});

test('AI ペンははじめから持っていて、筆箱にも入れられる（編集画面の道具は ai）', () => {
  const it = itemOf('ai-pen');
  assert.equal(it.type, 'ai');
  assert.equal(it.price, 0);
  assert.equal(KIND_OF.ai, 'ai');
  assert.ok(TOOL_TYPES.includes('ai'));
  const st = stationeryState({});
  assert.ok(st.owned.includes('ai-pen'));
  assert.ok(!st.slots.includes('ai-pen')); // はじめの筆箱の 6 本は変えない
  const put = stationeryState({slots: ['ai-pen']});
  assert.equal(put.slots[0], 'ai-pen');
});

// ---- Palette AI ----
function fakeRepo(monthUsd = 0) {
  const usage = [];
  return {usage, aiUsageSummary: () => ({monthUsd}), addAiUsage: (u) => usage.push(u)};
}
function fakeClient(replies) {
  const calls = [];
  return {
    calls,
    beta: {
      messages: {
        stream: (params) => ({
          finalMessage: async () => {
            calls.push(structuredClone(params));
            return replies[calls.length - 1];
          }
        })
      }
    }
  };
}
const OPTS = {
  model: 'claude-opus-5-5',
  material: '生物学 第3回',
  page: 3,
  mark: 'circle',
  selection: '光合成',
  pages: [
    {page: 3, text: '光合成は葉緑体で行われる。'},
    {page: 4, text: '明反応と暗反応がある。'}
  ],
  text: 'ここを説明して'
};

test('資料を優先する指示と、資料の本文・囲んだ文字が AI に渡る', async () => {
  assert.match(PALETTE_SYSTEM, /資料/);
  assert.match(PALETTE_SYSTEM, new RegExp(GENERAL));
  const body = paletteText(OPTS);
  assert.match(body, /光合成は葉緑体で行われる/);
  assert.match(body, /p\.4/);
  assert.match(body, /ここを説明して/);
  const repo = fakeRepo();
  const client = fakeClient([
    {
      stop_reason: 'end_turn',
      content: [{type: 'text', text: '光合成は葉緑体で糖を作るはたらきです（p.3）。'}],
      usage: {input_tokens: 1000, output_tokens: 200}
    }
  ]);
  const r = await askPalette({repo, client}, OPTS);
  assert.equal(r.answer, '光合成は葉緑体で糖を作るはたらきです（p.3）。');
  assert.deepEqual(r.pages, [3]);
  assert.equal(r.searched, false);
  assert.equal(r.general, false);
  const p = client.calls[0];
  assert.deepEqual(p.tools, [WEB_SEARCH]); // 資料で足りないときだけ使う（使うかは AI が決める）
  assert.equal(p.fallbacks, 'default');
  assert.equal(repo.usage[0].purpose, 'pen');
});

test('ウェブ検索が途中で止まったら（pause_turn）続きを頼み、出典と検索の費用を数える', async () => {
  const repo = fakeRepo();
  const client = fakeClient([
    {
      stop_reason: 'pause_turn',
      container: {id: 'cont_1'},
      content: [
        {type: 'server_tool_use', id: 's1', name: 'web_search', input: {query: '光合成 最新'}},
        {
          type: 'web_search_tool_result',
          tool_use_id: 's1',
          content: [{type: 'web_search_result', url: 'https://example.org/a', title: 'A'}]
        }
      ],
      usage: {input_tokens: 10, output_tokens: 10, server_tool_use: {web_search_requests: 1}}
    },
    {
      stop_reason: 'end_turn',
      content: [
        {
          type: 'text',
          text: `${GENERAL}最近の研究では…`,
          citations: [{type: 'web_search_result_location', url: 'https://example.org/b', title: 'B'}]
        }
      ],
      usage: {input_tokens: 10, output_tokens: 10}
    }
  ]);
  const r = await askPalette({repo, client}, OPTS);
  assert.equal(client.calls.length, 2);
  assert.equal(client.calls[1].container, 'cont_1');
  assert.equal(client.calls[1].messages.at(-1).role, 'assistant');
  assert.equal(r.searched, true);
  assert.equal(r.general, true);
  assert.deepEqual(
    r.web.map((s) => s.url),
    ['https://example.org/b', 'https://example.org/a'] // 引用した所を先に
  );
  assert.ok(repo.usage[0].cost >= SEARCH_USD);
  assert.equal(paletteCost('claude-opus-5-5', {server_tool_use: {web_search_requests: 2}}), 2 * SEARCH_USD);
});

test('ウェブ検索を切った・Claude Code のときは道具を渡さない。Claude Code の答えは JSON から読む', async () => {
  const off = fakeClient([{stop_reason: 'end_turn', content: [{type: 'text', text: 'はい'}], usage: {}}]);
  await askPalette({repo: fakeRepo(), client: off}, {...OPTS, web: false});
  assert.equal(off.calls[0].tools, undefined);
  const cli = fakeClient([
    {stop_reason: 'end_turn', content: [{type: 'text', text: JSON.stringify({answer: '答え (p.4)'})}], usage: {}}
  ]);
  const r = await askPalette(
    {repo: fakeRepo(), client: cli},
    {...OPTS, cli: true, image: 'data:image/png;base64,AAAA'}
  );
  assert.equal(r.answer, '答え (p.4)');
  assert.equal(cli.calls[0].tools, undefined);
  assert.equal(typeof cli.calls[0].messages[0].content, 'string'); // 絵は渡さない
});

test('絵があれば一緒に送る。上限・空の質問・断られたときは止める', async () => {
  const c = fakeClient([{stop_reason: 'end_turn', content: [{type: 'text', text: 'ok'}], usage: {}}]);
  await askPalette({repo: fakeRepo(), client: c}, {...OPTS, image: 'data:image/jpeg;base64,/9j/AAAA'});
  assert.equal(c.calls[0].messages[0].content[0].type, 'image');
  await assert.rejects(askPalette({repo: fakeRepo(99), client: c}, {...OPTS, limits: {perMonthUsd: 5}}), /上限/);
  await assert.rejects(askPalette({repo: fakeRepo(), client: c}, {...OPTS, text: '  '}), /質問/);
  const no = fakeClient([{stop_reason: 'refusal', content: [], usage: {}}]);
  await assert.rejects(askPalette({repo: fakeRepo(), client: no}, OPTS), /答えられません/);
});

test('出典は https / http だけ、同じ URL は 1 つ。ページの印を数える', () => {
  const s = webSources([
    {type: 'web_search_tool_result', content: [{type: 'web_search_result', url: 'javascript:alert(1)', title: 'x'}]},
    {type: 'web_search_tool_result', content: [{type: 'web_search_result', url: 'https://a.example', title: 'a'}]},
    {type: 'text', citations: [{type: 'web_search_result_location', url: 'https://a.example', title: 'a'}]}
  ]);
  assert.deepEqual(
    s.map((x) => x.url),
    ['https://a.example']
  );
  assert.deepEqual(pagesCited('（p.2）と(p.5-6)'), [2, 5, 6]);
});
