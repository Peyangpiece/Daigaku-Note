// PDF の編集画面：AI ペン（v0.39.0）。Viewer のメソッド（viewer.js が prototype に足す。this は Viewer）
// - わからない所を囲むか、下に線を引くと、右下に「Palette AI」のパネルが出て、そこについて質問できる
// - 送るもの：囲んだ所の PDF の文字・絵（手書き・図も読めるよう、ページの絵とペンの線を切り抜いた JPEG）、
//   そのページと前後のページの本文、資料の名前、質問とそれまでのやりとり（main の ai.pen → quiz/palette.js）
// - 答えは資料を優先し、足りない所は一般的な知識（［一般］の印）とウェブ検索で補う（設定 → AI・クイズで検索を切れる）
// - 囲みの印は、パネルを閉じるか次に囲むまで残る（注釈には残さない）
import {esc} from '../../ui-kit.js';
import {navigate} from '../../store.js';
import {
  QUICK_ASKS,
  answerBlocks,
  cropScale,
  markKind,
  markRegion,
  inPoly,
  pageText,
  textInRegion,
  typicalHeight
} from '../../../shared/ai-mark.js';
import {SVG_NS, api} from './shared.js';

/** なぞりの点の間引き（画面の px） */
const MARK_GAP = 2;
/** 前後のページの本文は、囲んだページから何ページまで送るか */
const NEAR = 1;
/** やりとりを覚えておく数（続けて聞くとき AI に渡す） */
const KEEP = 6;
/** なぞる線の色（光る虹色。橙 → 桃 → 紫 → 青） */
const GLOW = ['#ff9f43', '#ff5ea8', '#a66bff', '#4fa8ff'];
let glowId = 0;

/**
 * なぞる線の SVG：ぼかした太い光（glow）と細い線（line）、囲んだときの中の薄い色（fill）。どれも同じ虹色のグラデーションで、
 * 動きを減らす設定でなければ、色がゆっくり流れる（グラデーションを斜めにずらし続ける。reflect なので継ぎ目は出ない）
 */
function glowSvg() {
  const id = `ai-glow-${++glowId}`;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.classList.add('ai-mark');
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const stops = [...GLOW, GLOW[0]]
    .map((c, i, a) => `<stop offset="${(i / (a.length - 1)).toFixed(2)}" stop-color="${c}"/>`)
    .join('');
  const move = still
    ? ''
    : '<animateTransform attributeName="gradientTransform" type="translate" from="0 0" to="560 280" dur="5s" repeatCount="indefinite"/>';
  svg.innerHTML = `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="280" y2="140" spreadMethod="reflect">${stops}${move}</linearGradient></defs>`;
  const paths = ['fill', 'glow', 'line'].map((k) => {
    const el = document.createElementNS(SVG_NS, 'path');
    el.classList.add(`ai-mark__${k}`);
    el.setAttribute(k === 'fill' ? 'fill' : 'stroke', `url(#${id})`);
    svg.append(el);
    return el;
  });
  return {svg, paths};
}

export const methods = {
  /** AI ペンで押した：なぞり始める（パネルの中は、パネルが受ける） */
  startAiMark(e) {
    if (e.target.closest('.ai-panel')) return;
    // ペンを使ったあとの指：なぞらずに、1 本指でスクロールする（ペン・投げ縄と同じ）
    if (e.pointerType === 'touch' && this.penSeen) {
      if (!this.aiMark) this.pan = {pointer: e.pointerId, x: e.clientX, y: e.clientY};
      return;
    }
    const pageEl = e.target.closest('.pdf-page');
    if (!pageEl) return;
    e.preventDefault();
    this.finishEdit();
    this.select(null);
    const p = this.pages[Number(pageEl.dataset.page) - 1];
    if (!p?.viewport) return;
    const box = pageEl.getBoundingClientRect();
    const {svg, paths} = glowSvg();
    p.el.append(svg);
    this.aiMark = {pointer: e.pointerId, p, svg, paths, pts: [[e.clientX - box.left, e.clientY - box.top]]};
    try {
      this.pagesEl.setPointerCapture(e.pointerId);
    } catch {
      // 指がもう離れていた
    }
  },

  moveAiMark(e) {
    const m = this.aiMark;
    const box = m.p.el.getBoundingClientRect();
    for (const ev of e.getCoalescedEvents?.() ?? [e]) {
      const x = ev.clientX - box.left,
        y = ev.clientY - box.top;
      const last = m.pts.at(-1);
      if (Math.hypot(x - last[0], y - last[1]) >= MARK_GAP) m.pts.push([x, y]);
    }
    const d = `M${m.pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}`;
    for (const el of m.paths) el.setAttribute('d', d);
  },

  /** 離した：囲みか下線かを決めて、その所についてパネルを開く */
  async endAiMark() {
    const m = this.aiMark;
    this.aiMark = null;
    const kind = markKind(m.pts);
    if (!kind) return void m.svg.remove();
    // 囲み：始めと終わりを滑らかにつなぎ、中を薄く光らせる
    if (kind === 'circle') for (const el of m.paths) el.setAttribute('d', `${el.getAttribute('d') ?? ''}Z`);
    m.svg.dataset.kind = kind;
    this.aiTarget?.svg.remove(); // 前に囲んだ印は消す
    const p = m.p;
    const vp = p.viewport;
    p.textContent ??= await p.page?.getTextContent?.().catch(() => null);
    if (this.destroyed) return;
    const items = p.textContent?.items ?? [];
    const w = p.el.clientWidth,
      h = p.el.clientHeight;
    const region = markRegion(kind, m.pts, {lineH: typicalHeight(items, vp.transform, 16 * vp.scale), w, h});
    const inside =
      kind === 'circle'
        ? (x, y) => inPoly(m.pts, x, y)
        : (x, y) => x >= region.left && x <= region.right && y >= region.top && y <= region.bottom;
    const selection = textInRegion(items, vp.transform, vp.scale, inside);
    this.aiTarget = {p, svg: m.svg, kind, region, selection, image: null, history: []};
    this.openAiPanel();
  },

  /** 囲んだ所の絵（ページの絵＋ペンの線。JPEG の data: URL）。描けなければ null */
  aiCrop(t) {
    const {p, region: r} = t;
    const w = r.right - r.left,
      h = r.bottom - r.top;
    if (w < 4 || h < 4 || !p.canvas?.width) return null;
    const s = cropScale(w, h);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * s));
    c.height = Math.max(1, Math.round(h * s));
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    const k = p.canvas.width / Math.max(1, p.el.clientWidth); // ページの絵の、要素の 1px あたりの画素
    try {
      ctx.drawImage(p.canvas, r.left * k, r.top * k, w * k, h * k, 0, 0, c.width, c.height);
      // ペンの線（PDF の座標の path）
      const [a, b, cc, d, e, f] = p.viewport.transform;
      ctx.setTransform(a * s, b * s, cc * s, d * s, (e - r.left) * s, (f - r.top) * s);
      if (typeof Path2D === 'function')
        for (const el of p.ink?.children ?? []) {
          if (el.tagName !== 'path' || !el.getAttribute('d') || el.style.display === 'none') continue;
          ctx.fillStyle = el.getAttribute('fill') || '#000';
          ctx.fill(new Path2D(el.getAttribute('d')));
        }
      return c.toDataURL('image/jpeg', 0.85);
    } catch {
      return null; // 絵が読めない（描き直しの途中など）：文字だけで聞く
    }
  },

  /** 囲んだページと前後のページの本文 */
  async aiPages(num) {
    const out = [];
    for (let n = num - NEAR; n <= num + NEAR; n++) {
      const q = this.pages[n - 1];
      if (!q?.page?.getTextContent) continue;
      q.textContent ??= await q.page.getTextContent().catch(() => null);
      const text = pageText(q.textContent?.items);
      if (text) out.push({page: n, text});
    }
    return out;
  },

  // ---- パネル ----
  openAiPanel() {
    const t = this.aiTarget;
    let el = this.aiPanel;
    if (!el?.isConnected) {
      el = document.createElement('section');
      el.className = 'ai-panel';
      el.setAttribute('aria-label', 'Palette AI');
      this.root.append(el);
      this.aiPanel = el;
      el.addEventListener('click', (e) => this.onAiPanelClick(e));
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = el.querySelector('[data-ai="q"]');
        this.askAi(q.value);
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          this.closeAiPanel();
        }
      });
    }
    const quote = t.selection
      ? `「${esc(t.selection.length > 120 ? `${t.selection.slice(0, 120)}…` : t.selection)}」`
      : '（文字のない所：絵・手書きを読み取ります）';
    const quick = QUICK_ASKS.map(
      ([k, label]) => `<button type="button" class="ai-panel__quick" data-ai-quick="${k}">${label}</button>`
    ).join('');
    el.innerHTML = `
      <header class="ai-panel__head">
        <strong class="ai-panel__title">Palette AI</strong>
        <span class="muted ai-panel__where">p.${t.p.num}・${t.kind === 'circle' ? '囲んだ所' : '線を引いた所'}</span>
        <button type="button" class="ai-panel__close" data-ai="close" title="閉じる（Esc）" aria-label="閉じる"><span class="ico ico--close" aria-hidden="true"></span></button>
      </header>
      <p class="ai-panel__quote">${quote}</p>
      <div class="ai-panel__thread" data-ai="thread" aria-live="polite"></div>
      <div class="ai-panel__quicks">${quick}</div>
      <form class="ai-panel__ask">
        <input class="input" data-ai="q" maxlength="500" placeholder="ここについて質問する" aria-label="質問" />
        <button type="submit" class="btn btn--primary btn--small" data-ai="send">聞く</button>
      </form>
      <p class="muted ai-panel__note">資料を優先して答えます。［一般］は資料の外の知識です</p>`;
    el.hidden = false;
    el.querySelector('[data-ai="q"]').focus({preventScroll: true});
  },

  closeAiPanel() {
    this.aiTarget?.svg.remove();
    this.aiTarget = null;
    this.aiPanel?.remove();
    this.aiPanel = null;
  },

  onAiPanelClick(e) {
    const b = e.target.closest('button, a');
    if (!b) return;
    if (b.dataset.ai === 'close') return this.closeAiPanel();
    if (b.dataset.aiQuick) {
      const q = QUICK_ASKS.find(([k]) => k === b.dataset.aiQuick);
      if (q) this.askAi(q[2]);
      return;
    }
    if (b.dataset.aiPage) {
      const n = Number(b.dataset.aiPage);
      if (n >= 1 && n <= this.pages.length) this.jumpTo({page: n, y: 0});
      return;
    }
    if (b.dataset.ai === 'settings') navigate('/settings?tab=quiz');
  },

  /** 質問を送る（同じ囲みで続けて聞くと、前のやりとりも渡す） */
  async askAi(text) {
    const t = this.aiTarget;
    const q = String(text ?? '').trim();
    if (!t || !q || t.busy) return;
    const el = this.aiPanel;
    const thread = el.querySelector('[data-ai="thread"]');
    const input = el.querySelector('[data-ai="q"]');
    input.value = '';
    t.busy = true;
    el.classList.add('is-busy');
    t.svg.classList.add('is-thinking');
    for (const b of el.querySelectorAll('.ai-panel__quick, [data-ai="send"]')) b.disabled = true;
    const turn = document.createElement('div');
    turn.className = 'ai-turn';
    turn.innerHTML = `<p class="ai-turn__q">${esc(q)}</p><div class="ai-turn__a"><span class="ai-panel__wait">考えています…</span></div>`;
    thread.append(turn);
    turn.scrollIntoView({block: 'nearest'});
    try {
      t.image ??= this.aiCrop(t);
      const r = await api['ai.pen']({
        material: this.material?.name ?? '',
        page: t.p.num,
        mark: t.kind === 'circle' ? 'circle' : 'line',
        selection: t.selection,
        image: t.image,
        pages: await this.aiPages(t.p.num),
        history: t.history.slice(-KEEP),
        text: q
      });
      if (this.destroyed || this.aiTarget !== t) return;
      const a = turn.querySelector('.ai-turn__a');
      if (!r || r.error) {
        a.innerHTML = `<p class="ai-turn__error">${esc(r?.error ?? '答えを受け取れませんでした')}</p>${
          /API キー|同意|設定|AI を使えません/.test(r?.error ?? '')
            ? '<button type="button" class="btn btn--small" data-ai="settings">設定 → AI・クイズを開く</button>'
            : ''
        }`;
        return;
      }
      a.innerHTML = aiAnswerHtml(r);
      t.history.push({q, a: r.answer});
    } finally {
      t.busy = false;
      t.svg.classList.remove('is-thinking');
      if (this.aiPanel === el) {
        el.classList.remove('is-busy');
        for (const b of el.querySelectorAll('.ai-panel__quick, [data-ai="send"]')) b.disabled = false;
        turn.scrollIntoView({block: 'nearest'});
      }
    }
  }
};

/** 答え（{answer, web, general, searched}）の HTML */
export function aiAnswerHtml(r) {
  const body = answerBlocks(r.answer)
    .map((bl) => {
      const inner = bl.parts
        .map((x) =>
          x.t === 'bold'
            ? `<strong>${esc(x.v)}</strong>`
            : x.t === 'page'
              ? `<button type="button" class="ai-page" data-ai-page="${x.v}" title="資料の ${x.v} ページへ">p.${x.v}</button>`
              : esc(x.v)
        )
        .join('');
      const badge = bl.general ? '<span class="ai-badge" title="資料の外の、一般的な知識">一般</span>' : '';
      return bl.type === 'li' ? `<li>${badge}${inner}</li>` : `<p>${badge}${inner}</p>`;
    })
    .join('')
    .replace(/(<li>.*?<\/li>)+/g, (m) => `<ul>${m}</ul>`);
  const web = (r.web ?? [])
    .filter((s) => /^https:\/\//.test(s?.url ?? ''))
    .map(
      (s) =>
        `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || new URL(s.url).hostname)}</a></li>`
    )
    .join('');
  return `${body}${web ? `<div class="ai-turn__web"><span class="muted">ウェブで調べた所</span><ul>${web}</ul></div>` : ''}`;
}
