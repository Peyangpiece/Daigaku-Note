// 同じ大学の授業の候補（docs/SPEC.md §8.9）。大学のサイトのドメインごとに 1 つの Durable Object（名前はドメイン）。
// 持つもの：授業名・担当教員・教室の組と、入れた人数。人数は「組と端末の番号から作ったハッシュ」で数える
//   （塩はここにだけ置き、外へ出さない。ハッシュから端末の番号は戻せず、別の組のハッシュどうしも結び付かない）。
// だれが入れたか（アカウント・メールアドレス・端末の番号そのもの）は持たない。
// worker.js が Cloudflare の入口で、ここは sql を受け取って動く（テストで差し替える）
import {
  MIN_PEOPLE,
  SUBMIT_MAX,
  SUGGEST_MAX,
  cleanEntry,
  entryKey,
  norm,
  validClient
} from '../../../src/shared/course-catalog.js';
import {HttpError} from './plan.js';

/** 1 つの大学に置く組の上限（超えたら新しい組を受けない） */
export const ENTRY_LIMIT = 20000;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

export function createCatalog({sql, now = () => Date.now()}) {
  const rows = (q, ...a) => sql.exec(q, ...a).toArray();
  const run = (q, ...a) => void sql.exec(q, ...a).toArray();
  const one = (q, ...a) => rows(q, ...a)[0] ?? null;
  run(`CREATE TABLE IF NOT EXISTS entry (
    key TEXT PRIMARY KEY, name TEXT NOT NULL, teacher TEXT NOT NULL, room TEXT NOT NULL,
    name_norm TEXT NOT NULL, n INTEGER NOT NULL, updated INTEGER NOT NULL)`);
  run('CREATE TABLE IF NOT EXISTS vote (h TEXT PRIMARY KEY)');
  run('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  let salt = one("SELECT v FROM meta WHERE k = 'salt'")?.v;
  if (!salt) {
    salt = hex(crypto.getRandomValues(new Uint8Array(32)));
    run("INSERT INTO meta (k, v) VALUES ('salt', ?)", salt);
  }

  return {
    /** 組を受け取る。同じ端末が同じ組を何度送っても 1 人。戻りは数えた組の数 */
    async submit({client, entries}) {
      if (!validClient(client)) throw new HttpError(400, '端末の番号が違います');
      if (!Array.isArray(entries) || entries.length > SUBMIT_MAX) throw new HttpError(400, '組の数が多すぎます');
      let counted = 0;
      for (const raw of entries) {
        const e = cleanEntry(raw);
        if (!e) continue;
        const key = entryKey(e);
        const h = await sha256(`${salt}:${client}:${key}`);
        if (one('SELECT h FROM vote WHERE h = ?', h)) continue;
        const has = one('SELECT key FROM entry WHERE key = ?', key);
        if (!has && one('SELECT COUNT(*) AS c FROM entry').c >= ENTRY_LIMIT) continue;
        run('INSERT INTO vote (h) VALUES (?)', h);
        if (has) run('UPDATE entry SET n = n + 1, updated = ? WHERE key = ?', now(), key);
        else
          run(
            'INSERT INTO entry (key, name, teacher, room, name_norm, n, updated) VALUES (?, ?, ?, ?, ?, 1, ?)',
            key,
            e.name,
            e.teacher,
            e.room,
            norm(e.name),
            now()
          );
        counted++;
      }
      return {counted};
    },
    /** 授業名に q を含む組（MIN_PEOPLE 人以上が入れたもの）。名前の頭が合うもの → 人数の多いもの */
    suggest(q) {
      const qn = norm(q).slice(0, 80);
      if (!qn) return {items: []};
      const items = rows(
        `SELECT name, teacher, room, n FROM entry WHERE n >= ? AND instr(name_norm, ?) > 0
         ORDER BY (instr(name_norm, ?) = 1) DESC, n DESC, updated DESC LIMIT ?`,
        MIN_PEOPLE,
        qn,
        qn,
        SUGGEST_MAX
      ).map((r) => ({name: r.name, teacher: r.teacher, room: r.room, n: r.n}));
      return {items};
    }
  };
}
