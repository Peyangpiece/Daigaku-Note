// 同じ大学の授業の候補（docs/SPEC.md §8.9。v0.42.0）：パソコンと iPad で同じものを使う（ctx.catalog）。
// ・送る：授業名と、担当教員か教室を入れて保存したとき、その組を開発者のサーバーへ送る（だれかは送らない。端末ごとの番号だけ）
// ・候補：授業名を入れているとき、自分の授業（ほかの学期も）と、同じ大学で 2 人以上が入れた組を出す
// 大学のサイト（設定）を決めていない・共有をオフにした・共通のサービスのドメインのときは、送らず聞かない（自分の授業だけ）
import {SUGGEST_MAX, cleanEntry, entryKey, rankSuggestions, validDomain} from '../shared/course-catalog.js';
import {sharedHost} from '../shared/import-sites.js';

export const CATALOG_URL = 'https://api.daigakunote.com';
const CACHE_MS = 5 * 60_000;

const randomHex = () =>
  [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function createCatalogClient({repo, fetch = globalThis.fetch, url = CATALOG_URL, log = () => {}}) {
  const cache = new Map(); // q → {at, items}
  const domain = () => {
    const d = String(repo.getSetting('profile.universityDomain', '') ?? '');
    return validDomain(d) && !sharedHost(d) ? d : '';
  };
  const on = () => repo.getSetting('catalog.share', true) !== false && !!domain();
  const client = () => {
    let c = repo.getSetting('catalog.client', '');
    if (!/^[0-9a-f]{32}$/.test(c)) {
      c = randomHex();
      repo.setSetting('catalog.client', c);
    }
    return c;
  };

  /** 自分の授業（担当教員か教室があるもの）。いちばん先に出す */
  const mine = () =>
    repo
      .listCourses()
      .map((c) => cleanEntry(c))
      .filter(Boolean)
      .map((e) => ({...e, n: Infinity, mine: true}));

  return {
    enabled: on,
    /** 授業の組を送る（失敗しても何もしない。候補は大事なことではないので） */
    async submit(course) {
      const entry = cleanEntry(course);
      if (!entry || !on()) return false;
      try {
        const r = await fetch(`${url}/catalog/submit`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({domain: domain(), client: client(), entries: [entry]}),
          signal: AbortSignal.timeout(8000)
        });
        cache.clear();
        return r.ok;
      } catch (e) {
        log(`候補を送れませんでした：${e.message}`);
        return false;
      }
    },
    /** 授業名に q を含む候補。自分の授業 → 同じ大学の候補（名前の頭が合うもの → 人数の多いもの） */
    async suggest(q) {
      const text = String(q ?? '').slice(0, 80);
      const own = rankSuggestions(text, mine());
      let shared = [];
      if (on() && text.trim()) {
        const hit = cache.get(text);
        if (hit && Date.now() - hit.at < CACHE_MS) shared = hit.items;
        else
          try {
            const u = `${url}/catalog/suggest?domain=${encodeURIComponent(domain())}&q=${encodeURIComponent(text)}`;
            const r = await fetch(u, {signal: AbortSignal.timeout(4000)});
            const body = r.ok ? await r.json() : {};
            shared = (Array.isArray(body.items) ? body.items : [])
              .map((e) => cleanEntry(e) && {...cleanEntry(e), n: Number(e.n) || 0})
              .filter(Boolean);
            if (cache.size > 100) cache.clear();
            cache.set(text, {at: Date.now(), items: shared});
          } catch (e) {
            log(`候補を読めませんでした：${e.message}`);
          }
      }
      const seen = new Set(own.map(entryKey));
      return {
        items: [...own, ...shared.filter((e) => !seen.has(entryKey(e)))]
          .slice(0, SUGGEST_MAX)
          .map(({n, ...e}) => ({...e, n: Number.isFinite(n) ? n : null}))
      };
    }
  };
}
