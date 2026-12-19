// 表ごとの読み書き（DESIGN-M0 §5）。SQL はこのファイルの外に出さない。列名は表ごとの一覧で縛る。
import {ulid} from '../../shared/ids.js';
import {normalizeTemplate} from '../../shared/skin.js';
import {normText} from '../../shared/search.js';
import {LOCAL_COLUMNS, deviceId} from '../../shared/changes.js';

/** 行を列の値ごとにまとめる（{値: [行…]}） */
function groupBy(rows, key) {
  const out = {};
  for (const r of rows) (out[r[key]] ??= []).push(r);
  return out;
}

export const COLUMNS = {
  connection: [
    'id',
    'kind',
    'connector_id',
    'label',
    'base_url',
    'university_host',
    'recipe_version',
    'save_password',
    'session_json',
    'status',
    'last_sync_at',
    'allowed_hosts_json',
    'created_at',
    'updated_at'
  ],
  term: [
    'id',
    'label',
    'year',
    'folder',
    'start_date',
    'end_date',
    'rounds',
    'holidays_json',
    'swaps_json',
    'class_dates_json',
    'periods_json',
    'source',
    'days',
    'period_count',
    'period_ends_json'
  ],
  course: [
    'id',
    'term_id',
    'connection_id',
    'lms_id',
    'lms_url',
    'name',
    'folder_name',
    'weekday',
    'period',
    'weekday_from',
    'color',
    'tape_pattern',
    'sort_order',
    'hidden',
    'sync_enabled',
    'lms_missing',
    'generic_json',
    'font_json',
    'quiz_json',
    'full_synced_at',
    'kind',
    'dir',
    'scope',
    'skin_template_id',
    'skin_auto',
    'sticker_mode',
    'room',
    'absence_limit',
    'teacher',
    'exam_date',
    'created_at',
    'updated_at'
  ],
  round: ['id', 'course_id', 'number', 'title', 'title_user', 'folder_name', 'date', 'lms_ref', 'user_made'],
  round_note: ['round_id', 'body', 'updated_at'],
  material: [
    'id',
    'course_id',
    'round_id',
    'round_from',
    'url',
    'name',
    'path',
    'sha256',
    'size',
    'mime',
    'pages',
    'layout',
    'version',
    'lms_modified',
    'source',
    'status',
    'read_at',
    'downloaded_at',
    'base_sha256'
  ],
  sync_run: [
    'id',
    'connection_id',
    'kind',
    'course_id',
    'started_at',
    'finished_at',
    'courses',
    'materials',
    'failures',
    'timing_json'
  ],
  sync_event: ['id', 'run_id', 'level', 'course_id', 'code', 'message', 'at'],
  job: ['id', 'kind', 'payload_json', 'status', 'result_json', 'tries', 'created_at', 'updated_at'],
  quiz: [
    'id',
    'round_id',
    'version',
    'title',
    'status',
    'source_json',
    'generated_by',
    'error',
    'created_at',
    'updated_at'
  ],
  question: [
    'id',
    'quiz_id',
    'seq',
    'type',
    'q',
    'a',
    'o_json',
    'why_json',
    'n',
    'src_sha256',
    'src_page',
    'src_quote',
    'tags_json',
    'difficulty',
    'review',
    'report_reason',
    'deleted',
    'updated_at'
  ],
  attempt: ['id', 'question_id', 'mode', 'ok', 'answer', 'seconds', 'at'],
  srs: ['question_id', 's', 'due', 'at', 'c', 'lapses'],
  ai_usage: ['id', 'quiz_id', 'model', 'input', 'output', 'cache_read', 'cache_write', 'cost_usd', 'purpose', 'at'],
  annotation: [
    'id',
    'sha256',
    'page',
    'kind',
    'rect_json',
    'body',
    'style_json',
    'memorized',
    'z',
    'created_at',
    'updated_at'
  ],
  bookmark: ['id', 'sha256', 'page', 'y', 'name', 'created_at', 'updated_at'],
  skin_template: ['id', 'json', 'created_at', 'updated_at'],
  sticker: ['id', 'w', 'h', 'shape', 'folder', 'favorite', 'created_at'],
  task: [
    'id',
    'course_id',
    'round_id',
    'title',
    'due',
    'due_time',
    'kind',
    'note',
    'done_at',
    'source',
    'from_key',
    'material_id',
    'page',
    'created_at',
    'updated_at'
  ],
  attendance: ['id', 'course_id', 'date', 'status', 'created_at', 'updated_at'],
  study_time: ['id', 'day', 'course_id', 'device', 'seconds', 'updated_at']
};

const now = () => new Date().toISOString();

/** この端末だけの列（ほかの端末へ送らない列）しか変えないか。updated_at は数えない */
function onlyLocal(table, keys) {
  const local = LOCAL_COLUMNS[table];
  const ks = keys.filter((k) => k !== 'updated_at');
  return !!local && ks.length > 0 && ks.every((k) => local.includes(k));
}

function pick(table, row) {
  const cols = COLUMNS[table];
  if (!cols) throw new Error(`知らない表: ${table}`);
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (!cols.includes(k)) throw new Error(`${table} に列 ${k} はありません`);
    out[k] = v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v;
  }
  return out;
}

export class Repo {
  constructor(db) {
    this.db = db;
  }

  // ---- 共通 ----
  insert(table, row) {
    const r = pick(table, row);
    const keys = Object.keys(r);
    this.db
      .prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
      .run(...keys.map((k) => r[k]));
    return r;
  }
  update(table, id, patch, idColumn = 'id') {
    const r = pick(table, patch);
    const keys = Object.keys(r);
    if (!keys.length) return;
    const run = () =>
      this.db
        .prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE ${idColumn} = ?`)
        .run(...keys.map((k) => r[k]), id);
    // この端末だけの列（資料の置き場所など）しか変えないときは、変更として記録しない（ほかの端末へ送らない）。
    // 前は行ごと送り、受けた端末で、その端末のもっと新しい名前の変更などを古い値で上書きすることがあった（v0.32.10）
    if (onlyLocal(table, keys)) return this.quietly(run);
    run();
  }
  /** 変更の記録（change_log・row_clock のトリガ）を止めて fn を呼ぶ */
  quietly(fn) {
    const prev = this.db.prepare("SELECT v FROM sync_meta WHERE k = 'applying'").get()?.v ?? null;
    if (prev === '1') return fn();
    this.db.prepare("INSERT INTO sync_meta (k, v) VALUES ('applying', '1') ON CONFLICT(k) DO UPDATE SET v = '1'").run();
    try {
      return fn();
    } finally {
      this.db.prepare("DELETE FROM sync_meta WHERE k = 'applying'").run();
    }
  }
  get(table, id, idColumn = 'id') {
    if (!COLUMNS[table]) throw new Error(`知らない表: ${table}`);
    return this.db.prepare(`SELECT * FROM ${table} WHERE ${idColumn} = ?`).get(id) ?? null;
  }
  remove(table, id, idColumn = 'id') {
    if (!COLUMNS[table]) throw new Error(`知らない表: ${table}`);
    this.db.prepare(`DELETE FROM ${table} WHERE ${idColumn} = ?`).run(id);
  }
  transaction(fn) {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---- クイズ（SPEC §11） ----
  readMaterialText(sha256) {
    return this.db.prepare('SELECT page, text FROM material_text WHERE sha256 = ? ORDER BY page').all(sha256);
  }
  saveMaterialText(sha256, method, pages) {
    // norm：探すときに比べる形（shared/search.js。資料をまたぐ検索で LIKE に使う）
    const st = this.db.prepare(
      'INSERT OR REPLACE INTO material_text (sha256, page, text, method, norm) VALUES (?, ?, ?, ?, ?)'
    );
    this.transaction(() => {
      for (const p of pages) st.run(sha256, p.page, p.text, method, normText(p.text));
    });
  }
  roundNote(roundId) {
    return this.get('round_note', roundId, 'round_id');
  }
  latestQuiz(roundId) {
    return (
      this.db
        .prepare("SELECT * FROM quiz WHERE round_id = ? AND status != 'replaced' ORDER BY version DESC LIMIT 1")
        .get(roundId) ?? null
    );
  }
  insertQuiz(row) {
    const t = now();
    // 同じ回の古い版は「置き換えた」にする（記録は残す）
    this.db
      .prepare("UPDATE quiz SET status = 'replaced', updated_at = ? WHERE round_id = ? AND status != 'replaced'")
      .run(t, row.round_id);
    return this.insert('quiz', {created_at: t, updated_at: t, ...row});
  }
  insertQuestion(row) {
    return this.insert('question', {id: ulid(), deleted: 0, updated_at: now(), ...row});
  }
  updateQuestion(id, patch) {
    this.update('question', id, {...patch, updated_at: now()});
    return this.get('question', id);
  }
  /** 授業のクイズの一覧（回ごとの最新版）。問題数・要確認・正答率つき */
  /** 全授業のクイズ（state.get 用。授業ごとに 1 本ずつ引かない）。戻りは {授業の id: [quiz…]} */
  listQuizzesAll() {
    const rows = this.db
      .prepare(
        `SELECT z.*, r.course_id AS course_id, r.number AS round_number, r.title AS round_title, r.title_user AS round_title_user, r.user_made AS round_user_made,
           (SELECT COUNT(*) FROM question q WHERE q.quiz_id = z.id AND q.deleted = 0) AS count,
           (SELECT COUNT(*) FROM question q WHERE q.quiz_id = z.id AND q.deleted = 0 AND q.review IS NOT NULL) AS flagged,
           (SELECT COUNT(*) FROM attempt a JOIN question q ON q.id = a.question_id WHERE q.quiz_id = z.id) AS tries,
           (SELECT SUM(a.ok) FROM attempt a JOIN question q ON q.id = a.question_id WHERE q.quiz_id = z.id) AS correct,
           (SELECT MAX(a.at) FROM attempt a JOIN question q ON q.id = a.question_id WHERE q.quiz_id = z.id) AS last_at,
           (SELECT COUNT(DISTINCT a.question_id) FROM attempt a JOIN question q ON q.id = a.question_id
              WHERE q.quiz_id = z.id AND q.deleted = 0) AS answered,
           (SELECT COUNT(*) FROM question q WHERE q.quiz_id = z.id AND q.deleted = 0
              AND (SELECT a.ok FROM attempt a WHERE a.question_id = q.id ORDER BY a.at DESC LIMIT 1) = 0) AS wrong
         FROM quiz z JOIN round r ON r.id = z.round_id
         WHERE z.status != 'replaced' ORDER BY r.course_id, r.number`
      )
      .all();
    return groupBy(rows, 'course_id');
  }
  listQuizzes(courseId) {
    return this.db
      .prepare(
        `SELECT z.*, r.number AS round_number, r.title AS round_title, r.title_user AS round_title_user, r.user_made AS round_user_made,
           (SELECT COUNT(*) FROM question q WHERE q.quiz_id = z.id AND q.deleted = 0) AS count,
           (SELECT COUNT(*) FROM question q WHERE q.quiz_id = z.id AND q.deleted = 0 AND q.review IS NOT NULL) AS flagged,
           (SELECT COUNT(*) FROM attempt a JOIN question q ON q.id = a.question_id WHERE q.quiz_id = z.id) AS tries,
           (SELECT SUM(a.ok) FROM attempt a JOIN question q ON q.id = a.question_id WHERE q.quiz_id = z.id) AS correct,
           (SELECT MAX(a.at) FROM attempt a JOIN question q ON q.id = a.question_id WHERE q.quiz_id = z.id) AS last_at,
           (SELECT COUNT(DISTINCT a.question_id) FROM attempt a JOIN question q ON q.id = a.question_id
              WHERE q.quiz_id = z.id AND q.deleted = 0) AS answered,
           (SELECT COUNT(*) FROM question q WHERE q.quiz_id = z.id AND q.deleted = 0
              AND (SELECT a.ok FROM attempt a WHERE a.question_id = q.id ORDER BY a.at DESC LIMIT 1) = 0) AS wrong
         FROM quiz z JOIN round r ON r.id = z.round_id
         WHERE r.course_id = ? AND z.status != 'replaced' ORDER BY r.number`
      )
      .all(courseId);
  }
  /** 問題（復習の段階・まちがえた回数・最後の正誤つき） */
  listQuestions({quizIds = null, courseId = null, includeDeleted = false} = {}) {
    const where = [];
    const args = [];
    if (quizIds) (where.push(`q.quiz_id IN (${quizIds.map(() => '?').join(',')})`), args.push(...quizIds));
    if (courseId)
      (where.push("z.round_id IN (SELECT id FROM round WHERE course_id = ?) AND z.status != 'replaced'"),
        args.push(courseId));
    if (!includeDeleted) where.push('q.deleted = 0');
    return this.db
      .prepare(
        `SELECT q.*, z.round_id, s.s AS srs_s, s.due AS srs_due, s.at AS srs_at, s.c AS srs_c, s.lapses AS srs_lapses,
           (SELECT a.ok FROM attempt a WHERE a.question_id = q.id ORDER BY a.at DESC LIMIT 1) AS last_ok,
           (SELECT COUNT(*) FROM attempt a WHERE a.question_id = q.id) AS tries,
           (SELECT SUM(a.ok) FROM attempt a WHERE a.question_id = q.id) AS correct
         FROM question q JOIN quiz z ON z.id = q.quiz_id LEFT JOIN srs s ON s.question_id = q.id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY z.round_id, q.seq`
      )
      .all(...args);
  }
  /** 復習の対象（報告・削除していない、card 以外の、現役の版の問題） */
  reviewCandidates() {
    return this.db
      .prepare(
        `SELECT q.*, z.round_id, r.course_id, s.s AS srs_s, s.due AS srs_due, s.at AS srs_at, s.c AS srs_c, s.lapses AS srs_lapses
         FROM question q JOIN quiz z ON z.id = q.quiz_id JOIN round r ON r.id = z.round_id JOIN srs s ON s.question_id = q.id
         WHERE q.deleted = 0 AND q.report_reason IS NULL AND q.type != 'card' AND z.status != 'replaced'`
      )
      .all();
  }
  addAttempt({question_id, mode, ok, answer = null, seconds = null}) {
    return this.insert('attempt', {id: ulid(), question_id, mode, ok: ok ? 1 : 0, answer, seconds, at: now()});
  }
  saveSrs(questionId, e) {
    this.db
      .prepare('INSERT OR REPLACE INTO srs (question_id, s, due, at, c, lapses) VALUES (?, ?, ?, ?, ?, ?)')
      .run(questionId, e.s, new Date(e.due).toISOString(), new Date(e.at).toISOString(), e.c ?? 0, e.lapses ?? 0);
  }
  addAiUsage({model, usage, cost, purpose, quizId = null}) {
    return this.insert('ai_usage', {
      id: ulid(),
      quiz_id: quizId,
      model,
      input: usage.input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
      cache_read: usage.cache_read_input_tokens ?? 0,
      cache_write: usage.cache_creation_input_tokens ?? 0,
      cost_usd: cost,
      purpose,
      at: now()
    });
  }
  /** 今日の生成回数（日本時間）と今月の費用 */
  aiUsageSummary(at = new Date()) {
    const jst = new Date(at.getTime() + 9 * 3600e3).toISOString();
    const day = jst.slice(0, 10);
    const month = jst.slice(0, 7);
    const toJst = "strftime('%Y-%m-%d', datetime(at, '+9 hours'))";
    const today = this.db
      .prepare(`SELECT COUNT(*) c FROM ai_usage WHERE purpose = 'generate' AND ${toJst} = ?`)
      .get(day).c;
    const monthUsd = this.db
      .prepare(`SELECT COALESCE(SUM(cost_usd), 0) c FROM ai_usage WHERE substr(${toJst}, 1, 7) = ?`)
      .get(month).c;
    return {today, monthUsd};
  }

  // ---- settings ----
  getSetting(key, fallback = null) {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return r ? JSON.parse(r.value) : fallback;
  }
  /** 設定をすべて：[[名前, 値]]（iPad のデータを取り込むとき、このパソコンだけの設定を残すのに使う） */
  listSettings() {
    return this.db
      .prepare('SELECT key, value FROM settings')
      .all()
      .map((r) => [r.key, JSON.parse(r.value)]);
  }
  removeSetting(key) {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }
  setSetting(key, value) {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  // ---- 着せ替え（SPEC-KISEKAE.md） ----
  /** 自作のテンプレート。読むたびに今の形に整える（前の版で保存したものに、あとから足した部品の既定値を入れる） */
  listSkinTemplates() {
    return this.db
      .prepare('SELECT id, json FROM skin_template ORDER BY created_at')
      .all()
      .flatMap((r) => {
        try {
          return [normalizeTemplate(JSON.parse(r.json), {id: r.id})];
        } catch {
          return []; // 読めないものは出さない（新しすぎる版など）
        }
      });
  }
  /** 自作のテンプレートを保存する（あれば上書き）。t は normalizeTemplate を通したもの */
  saveSkinTemplate(t) {
    const at = now();
    const json = JSON.stringify(t);
    if (this.get('skin_template', t.id)) this.update('skin_template', t.id, {json, updated_at: at});
    else this.insert('skin_template', {id: t.id, json, created_at: at, updated_at: at});
    return t;
  }
  removeSkinTemplate(id) {
    this.remove('skin_template', id);
  }
  /** 資料（SHA-256）ごとの付箋の数（授業画面で、付箋のある資料に目印を出す）。まだ付箋に移していない前の版のしおりも数える */
  bookmarkCounts() {
    const out = {};
    const rows = this.db
      .prepare(
        `SELECT sha256, COUNT(*) AS n FROM bookmark GROUP BY sha256
         UNION ALL
         SELECT sha256, COUNT(*) AS n FROM annotation WHERE kind = 'stamp' AND json_extract(style_json, '$.type') = 'index' GROUP BY sha256`
      )
      .all();
    for (const r of rows) out[r.sha256] = (out[r.sha256] ?? 0) + Number(r.n);
    return out;
  }
  /** 資料（注釈の鍵 = base_sha256 か sha256）ごとの、隠した語のある文字隠しマーカーの数（§11.3 の「隠した箇所から穴埋めを作る」を出す判断） */
  maskCounts() {
    return Object.fromEntries(
      this.db
        .prepare(
          "SELECT sha256, COUNT(*) AS n FROM annotation WHERE kind = 'mask' AND TRIM(body) != '' GROUP BY sha256"
        )
        .all()
        .map((r) => [r.sha256, Number(r.n)])
    );
  }
  listStickers() {
    return this.db.prepare('SELECT * FROM sticker ORDER BY created_at DESC').all();
  }

  // ---- connection ----
  createConnection({kind, connector_id, label, base_url = null, university_host = null, recipe_version = null}) {
    const t = now();
    return this.insert('connection', {
      id: ulid(),
      kind,
      connector_id,
      label,
      base_url,
      university_host,
      recipe_version,
      save_password: 0,
      session_json: null,
      status: 'ok',
      last_sync_at: null,
      created_at: t,
      updated_at: t
    });
  }
  listConnections() {
    return this.db.prepare('SELECT * FROM connection ORDER BY created_at').all();
  }
  updateConnection(id, patch) {
    // この端末だけの列（ログインの記録）だけなら、更新の時刻も変えない（ほかの端末へ送らない）
    this.update('connection', id, onlyLocal('connection', Object.keys(patch)) ? patch : {...patch, updated_at: now()});
  }

  // ---- term ----
  upsertTerm(term) {
    const r = pick('term', term);
    const keys = Object.keys(r);
    this.db
      .prepare(
        `INSERT INTO term (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})
         ON CONFLICT(id) DO UPDATE SET ${keys
           .filter((k) => k !== 'id')
           .map((k) => `${k} = excluded.${k}`)
           .join(', ')}`
      )
      .run(...keys.map((k) => r[k]));
    return this.get('term', r.id);
  }
  listTerms() {
    return this.db.prepare('SELECT * FROM term ORDER BY start_date').all();
  }

  // ---- course ----
  listCourses({termId = null, connectionId = null} = {}) {
    const where = [],
      args = [];
    if (termId) (where.push('term_id = ?'), args.push(termId));
    if (connectionId) (where.push('connection_id = ?'), args.push(connectionId));
    return this.db
      .prepare(`SELECT * FROM course ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY sort_order, name`)
      .all(...args);
  }
  findCourseByLms(connectionId, lmsId) {
    return (
      this.db.prepare('SELECT * FROM course WHERE connection_id = ? AND lms_id = ?').get(connectionId, String(lmsId)) ??
      null
    );
  }
  courseFolderNames(termId) {
    return this.db
      .prepare('SELECT folder_name FROM course WHERE term_id = ?')
      .all(termId)
      .map((r) => r.folder_name);
  }
  createCourse(row) {
    const t = now();
    const maxOrder = this.db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) m FROM course WHERE term_id = ?')
      .get(row.term_id).m;
    const count = this.db.prepare('SELECT COUNT(*) c FROM course WHERE term_id = ?').get(row.term_id).c;
    // 着せ替えはアプリ全体で 1 つ（SPEC-KISEKAE §4.1）。授業にはテンプレートを付けない
    return this.insert('course', {
      id: ulid(),
      color: (count % 8) + 1,
      sort_order: maxOrder + 1,
      created_at: t,
      updated_at: t,
      ...row
    });
  }
  updateCourse(id, patch) {
    this.update('course', id, onlyLocal('course', Object.keys(patch)) ? patch : {...patch, updated_at: now()});
    return this.get('course', id);
  }

  // ---- round ----
  listRounds(courseId) {
    return this.db.prepare('SELECT * FROM round WHERE course_id = ? ORDER BY number').all(courseId);
  }
  /** 全授業の回（state.get 用）。戻りは {授業の id: [round…]} */
  listRoundsAll() {
    return groupBy(this.db.prepare('SELECT * FROM round ORDER BY course_id, number').all(), 'course_id');
  }
  findRound(courseId, number) {
    return this.db.prepare('SELECT * FROM round WHERE course_id = ? AND number = ?').get(courseId, number) ?? null;
  }
  /**
   * 授業（フォルダ）の記録を全部消す：回・資料・回のメモ・クイズ（問題・答えの記録・復習の段階・API の使用量）。
   * 注釈は中身（SHA-256）に結び付くので残す。パソコンのファイルは呼ぶ側で片付ける
   */
  removeCourseDeep(courseId) {
    const db = this.db;
    this.transaction(() => {
      const rounds = 'SELECT id FROM round WHERE course_id = ?';
      const quizzes = `SELECT id FROM quiz WHERE round_id IN (${rounds})`;
      const questions = `SELECT id FROM question WHERE quiz_id IN (${quizzes})`;
      db.prepare(`DELETE FROM srs WHERE question_id IN (${questions})`).run(courseId);
      db.prepare(`DELETE FROM attempt WHERE question_id IN (${questions})`).run(courseId);
      db.prepare(`DELETE FROM question WHERE quiz_id IN (${quizzes})`).run(courseId);
      db.prepare(`DELETE FROM ai_usage WHERE quiz_id IN (${quizzes})`).run(courseId);
      db.prepare(`DELETE FROM quiz WHERE round_id IN (${rounds})`).run(courseId);
      db.prepare(`DELETE FROM round_note WHERE round_id IN (${rounds})`).run(courseId);
      db.prepare('DELETE FROM material WHERE course_id = ?').run(courseId);
      db.prepare('DELETE FROM round WHERE course_id = ?').run(courseId);
      db.prepare('DELETE FROM course WHERE id = ?').run(courseId);
    });
  }
  createRound(row) {
    return this.insert('round', {id: ulid(), ...row});
  }
  updateRound(id, patch) {
    this.update('round', id, patch);
    return this.get('round', id);
  }

  // ---- material ----
  listMaterials(courseId) {
    return this.db.prepare('SELECT * FROM material WHERE course_id = ? ORDER BY downloaded_at').all(courseId);
  }
  /** 全授業の資料（state.get 用）。戻りは {授業の id: [material…]} */
  listMaterialsAll() {
    return groupBy(this.db.prepare('SELECT * FROM material ORDER BY course_id, downloaded_at').all(), 'course_id');
  }
  listMaterialsByRound(roundId) {
    return this.db.prepare('SELECT * FROM material WHERE round_id = ? ORDER BY name').all(roundId);
  }
  findMaterialsByUrl(url) {
    return this.db.prepare('SELECT * FROM material WHERE url = ?').all(url);
  }
  /** 中身で探す。注釈を描き込んで上書きした PDF は、元の中身（base_sha256）でも同じものとして見つける（同期で 2 重に取らない） */
  findMaterialByHash(courseId, sha256) {
    return (
      this.db
        .prepare(
          'SELECT * FROM material WHERE course_id = ? AND (sha256 = ? OR base_sha256 = ?) ORDER BY sha256 = ? DESC'
        )
        .get(courseId, sha256, sha256, sha256) ?? null
    );
  }
  findMaterialByPath(p) {
    return this.db.prepare('SELECT * FROM material WHERE path = ?').get(p) ?? null;
  }
  createMaterial(row) {
    return this.insert('material', {id: ulid(), downloaded_at: now(), ...row});
  }
  updateMaterial(id, patch) {
    this.update('material', id, patch);
    return this.get('material', id);
  }
  /** 授業ごとの未読の数（state.get 用）。戻りは {授業の id: 数} */
  countUnreadAll() {
    const out = {};
    for (const r of this.db
      .prepare("SELECT course_id, COUNT(*) c FROM material WHERE read_at IS NULL AND status = 'ok' GROUP BY course_id")
      .all())
      out[r.course_id] = r.c;
    return out;
  }
  countUnread(courseId) {
    return this.db
      .prepare("SELECT COUNT(*) c FROM material WHERE course_id = ? AND read_at IS NULL AND status = 'ok'")
      .get(courseId).c;
  }

  // ---- annotation（SPEC §9.6：ファイルの SHA-256 に結び付ける。パスではない）----
  listAnnotations(sha256) {
    return this.db.prepare('SELECT * FROM annotation WHERE sha256 = ? ORDER BY page, z, created_at').all(sha256);
  }
  /** 新しい注釈は id なしで渡す。既存の注釈は同じファイルのものだけ書き換える */
  saveAnnotation(sha256, id, row) {
    const t = now();
    if (!id) {
      const z = this.db
        .prepare('SELECT COALESCE(MAX(z), 0) m FROM annotation WHERE sha256 = ? AND page = ?')
        .get(sha256, row.page).m;
      return this.insert('annotation', {id: ulid(), sha256, z: z + 1, created_at: t, updated_at: t, ...row});
    }
    const cur = this.get('annotation', id);
    if (!cur || cur.sha256 !== sha256) throw new Error('注釈がありません');
    this.update('annotation', id, {...row, updated_at: t});
    return this.get('annotation', id);
  }
  /** 暗記モードの記録（覚えた 1・まだ 0・なし null）。中身は変えないので updated_at は進めない */
  setMemorized(sha256, id, value) {
    this.db
      .prepare('UPDATE annotation SET memorized = ? WHERE id = ? AND sha256 = ?')
      .run(value == null ? null : value ? 1 : 0, id, sha256);
  }
  removeAnnotation(sha256, id) {
    this.db.prepare('DELETE FROM annotation WHERE id = ? AND sha256 = ?').run(id, sha256);
  }

  // ---- bookmark（しおり。注釈と同じく SHA-256 に結び付ける）----
  listBookmarks(sha256) {
    return this.db.prepare('SELECT * FROM bookmark WHERE sha256 = ? ORDER BY page, y, created_at, id').all(sha256);
  }
  /** 新しいしおりは id なしで渡す。既存のしおりは同じファイルのものだけ書き換える */
  saveBookmark(sha256, id, row) {
    const t = now();
    if (!id) return this.insert('bookmark', {id: ulid(), sha256, created_at: t, updated_at: t, ...row});
    const cur = this.get('bookmark', id);
    if (!cur || cur.sha256 !== sha256) throw new Error('しおりがありません');
    this.update('bookmark', id, {...row, updated_at: t});
    return this.get('bookmark', id);
  }
  removeBookmark(sha256, id) {
    this.db.prepare('DELETE FROM bookmark WHERE id = ? AND sha256 = ?').run(id, sha256);
  }
  /** 注釈・しおりを別の元の PDF に付け替える（ノートにページを足して、元の写しのハッシュが変わったとき） */
  rekeyAnnotations(from, to) {
    if (!from || !to || from === to) return;
    this.db.prepare('UPDATE annotation SET sha256 = ? WHERE sha256 = ?').run(to, from);
    this.db.prepare('UPDATE bookmark SET sha256 = ? WHERE sha256 = ?').run(to, from);
  }

  /** その SHA-256 を中身・元の写しに使っている資料があるか（ノートを消すとき、注釈と元の写しを片付けてよいか） */
  shaInUse(sha) {
    return !!this.db.prepare('SELECT 1 FROM material WHERE sha256 = ? OR base_sha256 = ? LIMIT 1').get(sha, sha);
  }
  /** 写真（SHA-256）を貼った注釈がまだあるか（ノートを消したとき、写しを片付けてよいか） */
  photoInUse(ref) {
    if (!/^[0-9a-f]{64}$/.test(ref ?? '')) return true;
    return !!this.db
      .prepare('SELECT 1 FROM annotation WHERE kind = ? AND style_json LIKE ? LIMIT 1')
      .get('stamp', `%${ref}%`);
  }
  /** その元の PDF の注釈・しおりを全部消す（ノートを消したとき） */
  removeAnnotationsFor(sha) {
    this.db.prepare('DELETE FROM annotation WHERE sha256 = ?').run(sha);
    this.db.prepare('DELETE FROM bookmark WHERE sha256 = ?').run(sha);
  }

  // ---- sync ----
  startSyncRun({connection_id = null, kind, course_id = null}) {
    return this.insert('sync_run', {id: ulid(), connection_id, kind, course_id, started_at: now()});
  }
  finishSyncRun(id, {courses, materials, failures, timing}) {
    this.update('sync_run', id, {
      finished_at: now(),
      courses,
      materials,
      failures,
      timing_json: JSON.stringify(timing ?? {})
    });
  }
  addSyncEvent(run_id, {level, course_id = null, code = null, message}) {
    return this.insert('sync_event', {
      id: ulid(),
      run_id,
      level,
      course_id,
      code,
      message: String(message).slice(0, 500),
      at: now()
    });
  }
  /** 同期 1 回分の失敗（新しい順に max 件。授業の名前つき）。ホームの「失敗 n 件」を押したときに出す */
  syncErrors(runId, max = 20) {
    return this.db
      .prepare(
        "SELECT e.code, e.message, c.name AS course FROM sync_event e LEFT JOIN course c ON c.id = e.course_id WHERE e.run_id = ? AND e.level = 'error' ORDER BY e.at DESC LIMIT ?"
      )
      .all(runId, max)
      .map((r) => ({...r}));
  }
  /**
   * 最近の同期（終わったもの）。それぞれ、そのあいだに入った資料（LMS・お知らせから。50 件まで）と、失敗・知らせ（30 件まで）を付ける
   */
  syncHistory(limit = 10) {
    const runs = this.db
      .prepare('SELECT * FROM sync_run WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT ?')
      .all(limit);
    const saved = this.db.prepare(
      `SELECT m.name, c.name AS course, r.number AS round FROM material m
       JOIN course c ON c.id = m.course_id LEFT JOIN round r ON r.id = m.round_id
       WHERE m.source IN ('lms', 'notice') AND m.downloaded_at >= ? AND m.downloaded_at <= ?
       ORDER BY m.downloaded_at LIMIT 50`
    );
    const events = this.db.prepare(
      `SELECT e.level, e.message, c.name AS course FROM sync_event e LEFT JOIN course c ON c.id = e.course_id
       WHERE e.run_id = ? AND e.level IN ('error', 'warn') ORDER BY e.at LIMIT 30`
    );
    return runs.map((r) => ({
      id: r.id,
      kind: r.kind,
      started_at: r.started_at,
      finished_at: r.finished_at,
      materials: r.materials ?? 0,
      failures: r.failures ?? 0,
      saved: saved.all(r.started_at, r.finished_at).map((x) => ({...x})),
      events: events.all(r.id).map((x) => ({...x}))
    }));
  }
  lastSyncRun(connectionId = null) {
    return connectionId
      ? (this.db
          .prepare(
            'SELECT * FROM sync_run WHERE connection_id = ? AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1'
          )
          .get(connectionId) ?? null)
      : (this.db
          .prepare('SELECT * FROM sync_run WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1')
          .get() ?? null);
  }

  // ---- job ----
  enqueueJob(kind, payload = {}) {
    const t = now();
    return this.insert('job', {
      id: ulid(),
      kind,
      payload_json: JSON.stringify(payload),
      status: 'pending',
      tries: 0,
      created_at: t,
      updated_at: t
    });
  }
  /**
   * 次に動かすジョブ。pending はすぐに、waiting（やり直し待ち）は retryDelays[tries - 1] ミリ秒たってから拾う。
   * waiting をすぐ拾うと、失敗したジョブが待たずに何度も回る（オフラインのあいだずっと）
   */
  claimJob({retryDelays = [], at = Date.now()} = {}) {
    const due = (j) =>
      j.status === 'pending' ||
      (retryDelays[j.tries - 1] != null && Date.parse(j.updated_at) + retryDelays[j.tries - 1] <= at);
    const j = this.db
      .prepare("SELECT * FROM job WHERE status IN ('pending','waiting') ORDER BY created_at")
      .all()
      .find(due);
    if (!j) return null;
    this.update('job', j.id, {status: 'running', tries: j.tries + 1, updated_at: now()});
    return {...j, status: 'running', tries: j.tries + 1, payload: JSON.parse(j.payload_json)};
  }
  finishJob(id, status, result = null) {
    this.update('job', id, {status, result_json: result == null ? null : JSON.stringify(result), updated_at: now()});
  }
  /** 前に落ちたときに「実行中」のまま残ったジョブを、やり直せるよう pending に戻す（起動のときに呼ぶ） */
  resetRunningJobs() {
    return this.db.prepare("UPDATE job SET status = 'pending', updated_at = ? WHERE status = 'running'").run(now())
      .changes;
  }
  // ---- task（課題と締め切り。migrations/0018_task.sql）----
  listTasks() {
    return this.db.prepare('SELECT * FROM task ORDER BY due, due_time, created_at').all();
  }
  /** 足す（id なし）・書き換える。row は shared/tasks.js の cleanTask で直したもの */
  saveTask(id, row) {
    const t = now();
    if (!id) return this.insert('task', {id: ulid(), source: 'manual', created_at: t, updated_at: t, ...row});
    if (!this.get('task', id)) throw new Error('この課題は見つかりませんでした');
    this.update('task', id, {...row, updated_at: t});
    return this.get('task', id);
  }
  /** 済ませた・まだに戻す */
  setTaskDone(id, done) {
    if (!this.get('task', id)) throw new Error('この課題は見つかりませんでした');
    const t = now();
    this.update('task', id, {done_at: done ? t : null, updated_at: t});
    return this.get('task', id);
  }
  removeTask(id) {
    this.remove('task', id);
  }

  // ---- 勉強時間（migrations/0023_study_time.sql。shared/study.js） ----
  /** since（YYYY-MM-DD）からの勉強時間の行 */
  listStudy(since) {
    return this.db.prepare('SELECT day, course_id, seconds FROM study_time WHERE day >= ? ORDER BY day').all(since);
  }
  /** その日・そのフォルダに、この端末で勉強した秒を足す（行は端末ごと。同期で片方が消えないように） */
  addStudy(day, courseId, seconds) {
    const device = deviceId(this.db);
    const id = `${day}:${courseId}:${device}`;
    const have = this.get('study_time', id);
    const t = now();
    if (have) {
      this.update('study_time', id, {seconds: have.seconds + seconds, updated_at: t});
      return this.get('study_time', id);
    }
    return this.insert('study_time', {id, day, course_id: courseId, device, seconds, updated_at: t});
  }

  // ---- 出席（migrations/0019_attendance.sql。SPEC §8.8） ----
  listAttendance() {
    return this.db.prepare('SELECT * FROM attendance ORDER BY course_id, date').all();
  }
  /** 授業 1 回ぶんの出席を付ける。status が null なら消す（付けていない状態に戻す） */
  setAttendance(courseId, date, status) {
    const id = `${courseId}:${date}`;
    const have = this.get('attendance', id);
    const t = now();
    if (!status) {
      if (have) this.remove('attendance', id);
      return null;
    }
    if (have) {
      this.update('attendance', id, {status, updated_at: t});
      return this.get('attendance', id);
    }
    return this.insert('attendance', {id, course_id: courseId, date, status, created_at: t, updated_at: t});
  }
  /** 本文を読んである資料の、ページの本文（締め切りを見つけるため） */
  materialTextFor(sha256List) {
    if (!sha256List.length) return [];
    return this.db
      .prepare(
        `SELECT sha256, page, text FROM material_text WHERE sha256 IN (${sha256List.map(() => '?').join(',')}) ORDER BY sha256, page`
      )
      .all(...sha256List);
  }

  pendingJobs() {
    return this.db
      .prepare("SELECT * FROM job WHERE status IN ('pending','waiting','running') ORDER BY created_at")
      .all();
  }
}
