// 資料の本文から、締め切りらしい所の候補を集める（SPEC §8.7。窓口は ipc/tasks.js の task.suggest）。名前は「授業名 第N回 レポート」。
// 今の学期の授業（とフォルダの授業）の資料で、本文を読んであるもの（material_text）を見る。足したもの・無視したものは出さない
import {decodeEntities, findDeadlines, taskTitle} from '../shared/tasks.js';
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
