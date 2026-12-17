// 同じ大学の授業の候補（docs/SPEC.md §8.9。v0.42.0）：パソコンと iPad で同じものを使う（ctx.catalog）。
// ・送る：授業名と、担当教員か教室を入れて保存したとき、その組を開発者のサーバーへ送る（だれかは送らない。端末ごとの番号だけ）
// ・候補：授業名を入れているとき、自分の授業（ほかの学期も）と、同じ大学で 2 人以上が入れた組を出す
// 大学を一覧から選んでいない・共有をオフにしたときは、送らず聞かない（自分の授業だけ）。大学は学校コードで分ける（v0.43.0）
import {SUGGEST_MAX, cleanEntry, cleanLayout, entryKey, rankSuggestions} from '../shared/course-catalog.js';
import {universityByName, validSchoolCode} from '../shared/university-search.js';

export const CATALOG_URL = 'https://api.daigakunote.com';
const CACHE_MS = 5 * 60_000;

const randomHex = () =>
  [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function createCatalogClient({repo, fetch = globalThis.fetch, url = CATALOG_URL, log = () => {}}) {
  const cache = new Map(); // q → {at, items}
  let layoutCache = null; // {school, at, value}
  // 大学の見分け（v0.43.0）：一覧から選んだ大学の学校コード（文部科学省）。前の版で入れた大学名が一覧の名前と同じなら、その学校コード。
  // 大学のサイトの URL では分けない（同じ大学でもサイトのドメインが人によって違い、共通のサービスのこともあるため）
  const school = () => {
    const c = String(repo.getSetting('profile.universityCode', '') ?? '');
    if (validSchoolCode(c)) return c;
    return universityByName(repo.getSetting('profile.university', ''))?.code ?? '';
  };
  const on = () => repo.getSetting('catalog.share', true) !== false && !!school();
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
          body: JSON.stringify({school: school(), client: client(), entries: [entry]}),
          signal: AbortSignal.timeout(8000)
        });
        cache.clear();
        return r.ok;
      } catch (e) {
        log(`候補を送れませんでした：${e.message}`);
        return false;
      }
    },
    /** 時間割の型を送る（v0.43.0。保存したとき。失敗しても何もしない） */
    async submitLayout(raw) {
      const layout = cleanLayout(raw);
      if (!layout || !on()) return false;
      try {
        const r = await fetch(`${url}/catalog/layout`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({school: school(), client: client(), layout}),
          signal: AbortSignal.timeout(8000)
        });
        layoutCache = null;
        return r.ok;
      } catch (e) {
        log(`時間割の型を送れませんでした：${e.message}`);
        return false;
      }
    },
    /** 同じ大学で 2 人以上が使っている時間割の型 {layout, n}。なければ・使わない設定なら null */
    async sharedLayout() {
      if (!on()) return null;
      if (layoutCache && layoutCache.school === school() && Date.now() - layoutCache.at < CACHE_MS)
        return layoutCache.value;
      let value = null;
      try {
        const r = await fetch(`${url}/catalog/layout?school=${encodeURIComponent(school())}`, {
          signal: AbortSignal.timeout(4000)
        });
        const body = r.ok ? await r.json() : {};
        const layout = cleanLayout(body.layout);
        value = layout ? {layout, n: Number(body.n) || 0} : null;
      } catch (e) {
        log(`時間割の型を読めませんでした：${e.message}`);
        return null; // 読めなかったときは覚えない（次にまた聞く）
      }
      layoutCache = {school: school(), at: Date.now(), value};
      return value;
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
            const u = `${url}/catalog/suggest?school=${encodeURIComponent(school())}&q=${encodeURIComponent(text)}`;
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
