// 資料の本文から、締め切りらしい所の候補を集める（SPEC §8.7。窓口は ipc/tasks.js の task.suggest）。名前は「授業名 第N回 レポート」。
// 今の学期の授業（とフォルダの授業）の資料で、本文を読んであるもの（material_text）を見る。足したもの・無視したものは出さない
import {decodeEntities, findDeadlines, roundIn, taskLabel, taskTitle} from '../shared/tasks.js';
import {currentTerm} from '../shared/term.js';

export const SUGGEST_MAX = 30;

/**
 * @param {import('./db/repo.js').Repo} repo
 * @param {{today: string, courseId?: string}} opt
 * @returns {{suggestions: object[], unread: boolean}} unread：本文をまだ読んでいない資料がある
 */
export function suggestTasks(repo, {today, courseId} = {}) {
  const terms = repo.listTerms();
  const termNow = currentTerm(terms, today) ?? terms.at(-1); // ホームと同じ「今の学期」
  const courses = repo
    .listCourses()
    .filter((c) => (courseId ? c.id === courseId : !termNow || c.term_id === termNow.id || c.kind === 'folder'));
  const byCourse = repo.listMaterialsAll();
  const mats = courses.flatMap((c) =>
    (byCourse[c.id] ?? []).filter((m) => m.status === 'ok' && m.sha256).map((m) => ({...m, course: c}))
  );
  const bySha = new Map();
  for (const r of repo.materialTextFor([...new Set(mats.map((m) => m.sha256))])) {
    if (!bySha.has(r.sha256)) bySha.set(r.sha256, []);
    bySha.get(r.sha256).push({page: r.page, text: r.text});
  }
  const taken = new Set(
    repo
      .listTasks()
      .map((t) => t.from_key)
      .filter(Boolean)
  );
  const dismissed = new Set(repo.getSetting('tasks.dismissed', []) ?? []);
  // 資料の回（本文に「第 N 回」がないときの名前に使う）
  const roundNo = new Map(
    Object.values(repo.listRoundsAll())
      .flat()
      .map((r) => [r.id, r.number])
  );
  const out = [];
  const seen = new Set();
  for (const m of mats) {
    const pages = bySha.get(m.sha256);
    if (!pages) continue;
    for (const s of findDeadlines(pages, {base: today, sha: m.sha256})) {
      if (taken.has(s.key) || dismissed.has(s.key) || seen.has(s.key)) continue;
      seen.add(s.key);
      // 名前は「授業名 第N回 レポート」（本文の行そのものは quote に出す）
      const round = s.round ?? roundNo.get(m.round_id) ?? null;
      out.push({
        ...s,
        title: taskTitle({course: m.course.name, round, label: s.label}),
        round,
        course_id: m.course.id,
        course: decodeEntities(m.course.name),
        round_id: m.round_id ?? null,
        material_id: m.id,
        material: decodeEntities(m.name)
      });
    }
  }
  out.sort((a, b) => a.due.localeCompare(b.due));
  return {suggestions: out.slice(0, SUGGEST_MAX), unread: mats.some((m) => !bySha.has(m.sha256))};
}

/**
 * 前の版（v0.41.0 まで）で資料から足した課題の名前を、「授業名 第N回 課題の名前」に直す（v0.41.1）。
 * 足したときの名前のまま（key の最後の部分と同じ）のものだけ。自分で書き換えた名前は変えない。
 * 名前のほかは変えない（updated_at も。その日の締め切りの知らせが出なくならないように）。何度呼んでも同じ
 * @returns {number} 直した数
 */
export function retitleTasks(repo) {
  const courses = new Map(repo.listCourses().map((c) => [c.id, c]));
  const roundNo = new Map(
    Object.values(repo.listRoundsAll())
      .flat()
      .map((r) => [r.id, r.number])
  );
  let n = 0;
  for (const t of repo.listTasks()) {
    if (t.source !== 'material' || !t.from_key) continue;
    const parts = t.from_key.split(':');
    if (parts.length < 4) continue;
    const [sha, page, due] = parts;
    const old = parts.slice(3).join(':');
    const course = courses.get(t.course_id);
    if (t.title !== old || !course) continue;
    // 本文があれば、同じ候補を見つけ直して短い名前と回を取る。なければ前の名前から
    const pages = repo
      .materialTextFor([sha])
      .filter((r) => r.page === Number(page))
      .map((r) => ({page: r.page, text: r.text}));
    const hit = findDeadlines(pages, {base: due, sha}).find((x) => x.key === t.from_key);
    const material = t.material_id ? repo.get('material', t.material_id) : null;
    const round = hit?.round ?? roundIn(old) ?? roundNo.get(material?.round_id) ?? null;
    const title = taskTitle({course: course.name, round, label: hit?.label ?? taskLabel(old, t.kind)});
    if (title === t.title) continue;
    repo.update('task', t.id, {title});
    n++;
  }
  return n;
}
