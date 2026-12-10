// 会員の台帳（管理者ページ用。docs/ADMIN.md）。1 つの Durable Object（名前 main）がすべてを持つ。
// 持つもの：会員（メールアドレス・作った日・最後に使った日・使っている量・有料版の期限）、
//   月ごとに使った会員、招待コード（発行・使われた・止めた）、管理者の操作の記録、月次レポート。
// ノートの中身は持たない（同期のサーバーに置くものは暗号化してあり、ここには来ない）。
// worker.js が Cloudflare の入口で、ここは sql を受け取って動く（テストで差し替える）

/** 月（日本時間）の境目：'2026-12' → その月の始まりと次の月の始まり（ミリ秒） */
export function monthRange(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month ?? ''));
  if (!m) throw new Error('月の形が違います');
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) throw new Error('月の形が違います');
  const start = Date.UTC(y, mo - 1, 1) - 9 * 3_600_000;
  const end = Date.UTC(y, mo, 1) - 9 * 3_600_000;
  return {start, end};
}
/** その時刻の月（日本時間） */
export const monthOf = (t) => new Date(t + 9 * 3_600_000).toISOString().slice(0, 7);
/** 前の月 */
export function prevMonth(month) {
  const {start} = monthRange(month);
  return monthOf(start - 1);
}

export function createRegistry({sql, now = () => Date.now()}) {
  const rows = (q, ...a) => sql.exec(q, ...a).toArray();
  const run = (q, ...a) => void sql.exec(q, ...a).toArray();
  const one = (q, ...a) => rows(q, ...a)[0] ?? null;
  run(`CREATE TABLE IF NOT EXISTS member (
    acct TEXT PRIMARY KEY, email TEXT, created INTEGER, seen INTEGER,
    used INTEGER DEFAULT 0, count INTEGER DEFAULT 0, plan_until INTEGER DEFAULT 0, deleted INTEGER)`);
  run('CREATE INDEX IF NOT EXISTS member_email ON member (email)');
  run('CREATE TABLE IF NOT EXISTS active (month TEXT, acct TEXT, PRIMARY KEY (month, acct))');
  run(`CREATE TABLE IF NOT EXISTS code (
    id INTEGER PRIMARY KEY, kind TEXT, text TEXT, memo TEXT, until INTEGER, created INTEGER, by TEXT,
    acct TEXT, revoked INTEGER, revoked_by TEXT)`);
  run('CREATE TABLE IF NOT EXISTS redeem (id INTEGER, acct TEXT, at INTEGER, PRIMARY KEY (id, acct))');
  run(`CREATE TABLE IF NOT EXISTS audit (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, admin TEXT, action TEXT, target TEXT, detail TEXT)`);
  run('CREATE TABLE IF NOT EXISTS report (month TEXT PRIMARY KEY, data TEXT, created INTEGER)');

  const memberRow = (r) =>
    r && {
      acct: r.acct,
      email: r.email ?? null,
      created: r.created ? new Date(Number(r.created)).toISOString() : null,
      seen: r.seen ? new Date(Number(r.seen)).toISOString() : null,
      used: Number(r.used ?? 0),
      count: Number(r.count ?? 0),
      planUntil: Number(r.plan_until) ? new Date(Number(r.plan_until)).toISOString() : null,
      paid: Number(r.plan_until ?? 0) > now(),
      deleted: r.deleted ? new Date(Number(r.deleted)).toISOString() : null
    };
  const codeRow = (r) =>
    r && {
      id: Number(r.id),
      kind: r.kind,
      code: r.text ?? null,
      memo: r.memo ?? '',
      until: r.until ? new Date(Number(r.until)).toISOString() : null,
      created: r.created ? new Date(Number(r.created)).toISOString() : null,
      by: r.by ?? null,
      acct: r.acct ?? null,
      revoked: r.revoked ? new Date(Number(r.revoked)).toISOString() : null,
      revokedBy: r.revoked_by ?? null,
      redeemed: Number(r.redeemed ?? 0),
      expired: Number(r.until ?? 0) <= now()
    };
  const ensure = (acct, t) =>
    run('INSERT INTO member (acct, created) VALUES (?, ?) ON CONFLICT(acct) DO NOTHING', acct, t);
  const markActive = (acct, t) =>
    run('INSERT INTO active (month, acct) VALUES (?, ?) ON CONFLICT DO NOTHING', monthOf(t), acct);

  return {
    /** ログインした（作った）：メールアドレスを持つ */
    joined({acct, email, created}) {
      const t = now();
      ensure(acct, Number(created) || t);
      run(
        'UPDATE member SET email = ?, seen = ?, deleted = NULL, created = COALESCE(created, ?) WHERE acct = ?',
        email ?? null,
        t,
        Number(created) || t,
        acct
      );
      markActive(acct, t);
    },
    /** 使った（1 日に 1 度）：量と有料版の期限も写す */
    seen({acct, used, count, planUntil}) {
      const t = now();
      ensure(acct, t);
      run(
        'UPDATE member SET seen = ?, used = ?, count = ?, plan_until = ? WHERE acct = ?',
        t,
        Number(used) || 0,
        Number(count) || 0,
        Number(planUntil) || 0,
        acct
      );
      markActive(acct, t);
    },
    /** アカウントが消えた：メールアドレスは消し、数えるための番号と日付だけ残す */
    deleted(acct) {
      run(
        'UPDATE member SET email = NULL, used = 0, count = 0, plan_until = 0, deleted = ? WHERE acct = ?',
        now(),
        acct
      );
    },
    /** 有料版の証明が使われた。止めたコードなら {revoked: true} */
    redeemed({acct, id, until}) {
      const c = one('SELECT revoked FROM code WHERE id = ?', id);
      if (c?.revoked) return {revoked: true};
      // 台帳にあるコード（ここで発行・控えたもの）だけ「使われた」と数える（サブスクリプションの証明は数えない）
      if (c) run('INSERT INTO redeem (id, acct, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', id, acct, now());
      run('UPDATE member SET plan_until = MAX(COALESCE(plan_until, 0), ?) WHERE acct = ?', Number(until) || 0, acct);
      return {revoked: false};
    },
    isRevoked: (id) => !!one('SELECT revoked FROM code WHERE id = ?', id)?.revoked,

    /** 招待コードを控える（kind：admin＝ここで発行・mac＝開発者の Mac で発行したものを止めるために控えた） */
    addCode({id, kind = 'admin', text = null, memo = '', until, by = null, acct = null}) {
      run(
        `INSERT INTO code (id, kind, text, memo, until, created, by, acct) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET memo = COALESCE(NULLIF(excluded.memo, ''), code.memo)`,
        id,
        kind,
        text,
        String(memo ?? '').slice(0, 200),
        Number(until) || 0,
        now(),
        by,
        acct
      );
      return codeRow(one('SELECT * FROM code WHERE id = ?', id));
    },
    /** 止める：使ったアカウント（と付けた先）を返す（そのアカウントの有料版を外すため） */
    revokeCode(id, by) {
      const c = one('SELECT * FROM code WHERE id = ?', id);
      if (!c) return null;
      if (!c.revoked) run('UPDATE code SET revoked = ?, revoked_by = ? WHERE id = ?', now(), by, id);
      const accts = rows('SELECT acct FROM redeem WHERE id = ?', id).map((r) => r.acct);
      if (c.acct && !accts.includes(c.acct)) accts.push(c.acct);
      return {code: codeRow(one('SELECT * FROM code WHERE id = ?', id)), accts};
    },
    code: (id) =>
      codeRow(
        one('SELECT c.*, (SELECT COUNT(*) FROM redeem r WHERE r.id = c.id) AS redeemed FROM code c WHERE id = ?', id)
      ),
    codes({q = '', limit = 50, offset = 0, state = ''} = {}) {
      const like = `%${String(q).trim()}%`;
      const t = now();
      const cond =
        state === 'live'
          ? 'AND revoked IS NULL AND until > ?'
          : state === 'revoked'
            ? 'AND revoked IS NOT NULL AND ? >= 0'
            : state === 'expired'
              ? 'AND revoked IS NULL AND until <= ?'
              : 'AND ? >= 0';
      const list = rows(
        `SELECT c.*, (SELECT COUNT(*) FROM redeem r WHERE r.id = c.id) AS redeemed FROM code c
         WHERE (memo LIKE ? OR CAST(id AS TEXT) LIKE ? OR COALESCE(acct, '') LIKE ?) ${cond}
         ORDER BY created DESC LIMIT ? OFFSET ?`,
        like,
        like,
        like,
        t,
        Math.min(Number(limit) || 50, 200),
        Number(offset) || 0
      ).map(codeRow);
      return {codes: list};
    },
    redeemers: (id) =>
      rows(
        'SELECT r.acct, r.at, m.email FROM redeem r LEFT JOIN member m ON m.acct = r.acct WHERE r.id = ? ORDER BY r.at',
        id
      ).map((r) => ({acct: r.acct, email: r.email ?? null, at: new Date(Number(r.at)).toISOString()})),

    member: (acct) => memberRow(one('SELECT * FROM member WHERE acct = ?', acct)),
    /** 一覧：q はメールアドレスか番号の一部。sort：seen・created・used・email */
    members({q = '', sort = 'seen', limit = 50, offset = 0, filter = ''} = {}) {
      const like = `%${String(q).trim().toLowerCase()}%`;
      const order =
        {seen: 'seen DESC', created: 'created DESC', used: 'used DESC', email: 'email ASC'}[sort] ?? 'seen DESC';
      const t = now();
      const cond =
        filter === 'paid'
          ? 'AND deleted IS NULL AND plan_until > ?'
          : filter === 'free'
            ? 'AND deleted IS NULL AND COALESCE(plan_until, 0) <= ?'
            : filter === 'deleted'
              ? 'AND deleted IS NOT NULL AND ? >= 0'
              : filter === 'nomail'
                ? 'AND deleted IS NULL AND email IS NULL AND ? >= 0'
                : 'AND deleted IS NULL AND ? >= 0';
      const lim = Math.min(Number(limit) || 50, 200);
      const off = Number(offset) || 0;
      const list = rows(
        `SELECT * FROM member WHERE (COALESCE(email, '') LIKE ? OR acct LIKE ?) ${cond} ORDER BY ${order} LIMIT ? OFFSET ?`,
        like,
        like,
        t,
        lim,
        off
      ).map(memberRow);
      const total = Number(
        one(`SELECT COUNT(*) AS n FROM member WHERE (COALESCE(email, '') LIKE ? OR acct LIKE ?) ${cond}`, like, like, t)
          .n
      );
      return {members: list, total};
    },
    codesOf: (acct) =>
      rows(
        `SELECT c.*, (SELECT COUNT(*) FROM redeem r WHERE r.id = c.id) AS redeemed FROM code c
         WHERE c.acct = ? OR c.id IN (SELECT id FROM redeem WHERE acct = ?) ORDER BY created DESC`,
        acct,
        acct
      ).map(codeRow),
    /** R2 にある番号から台帳を埋める（メールアドレスは次のログインで入る） */
    adopt(accts) {
      const t = now();
      let added = 0;
      for (const a of accts) {
        if (one('SELECT acct FROM member WHERE acct = ?', a)) continue;
        run('INSERT INTO member (acct, created) VALUES (?, ?)', a, t);
        added++;
      }
      return {added};
    },

    log(admin, action, target = '', detail = '') {
      run(
        'INSERT INTO audit (at, admin, action, target, detail) VALUES (?, ?, ?, ?, ?)',
        now(),
        admin ?? null,
        action,
        String(target ?? ''),
        typeof detail === 'string' ? detail : JSON.stringify(detail)
      );
    },
    audit({limit = 100, before = null} = {}) {
      return rows(
        'SELECT * FROM audit WHERE seq < ? ORDER BY seq DESC LIMIT ?',
        Number(before) || Number.MAX_SAFE_INTEGER,
        Math.min(Number(limit) || 100, 500)
      ).map((r) => ({
        seq: Number(r.seq),
        at: new Date(Number(r.at)).toISOString(),
        admin: r.admin,
        action: r.action,
        target: r.target,
        detail: r.detail
      }));
    },

    /** 台帳から数える（月の範囲。Stripe の数は呼んだ側が足す） */
    stats(month) {
      const {start, end} = monthRange(month);
      const t = now();
      const at = Math.min(end, t);
      // 「その時の数」は、月の終わりから 3 日のうちにしか数えられない（あとは今の数になってしまう）
      const snap = t < end + 3 * 86_400_000;
      const n = (q, ...a) => Number(one(q, ...a).n);
      return {
        month,
        members: n(
          'SELECT COUNT(*) AS n FROM member WHERE created < ? AND (deleted IS NULL OR deleted >= ?)',
          end,
          end
        ),
        newMembers: n('SELECT COUNT(*) AS n FROM member WHERE created >= ? AND created < ?', start, end),
        deletedMembers: n('SELECT COUNT(*) AS n FROM member WHERE deleted >= ? AND deleted < ?', start, end),
        activeMembers: n('SELECT COUNT(*) AS n FROM active WHERE month = ?', month),
        paidMembers: snap ? n('SELECT COUNT(*) AS n FROM member WHERE deleted IS NULL AND plan_until > ?', at) : null,
        storage: snap ? Number(one('SELECT COALESCE(SUM(used), 0) AS n FROM member WHERE deleted IS NULL').n) : null,
        files: snap ? Number(one('SELECT COALESCE(SUM(count), 0) AS n FROM member WHERE deleted IS NULL').n) : null,
        codesIssued: n(
          "SELECT COUNT(*) AS n FROM code WHERE kind = 'admin' AND created >= ? AND created < ?",
          start,
          end
        ),
        codesRedeemed: n(
          'SELECT COUNT(*) AS n FROM (SELECT id, MIN(at) AS first FROM redeem GROUP BY id) WHERE first >= ? AND first < ?',
          start,
          end
        ),
        codesRevoked: n('SELECT COUNT(*) AS n FROM code WHERE revoked >= ? AND revoked < ?', start, end),
        liveCodes: snap ? n('SELECT COUNT(*) AS n FROM code WHERE revoked IS NULL AND until > ?', at) : null,
        at: new Date(t).toISOString()
      };
    },
    saveReport(month, data) {
      run(
        'INSERT INTO report (month, data, created) VALUES (?, ?, ?) ON CONFLICT(month) DO UPDATE SET data = excluded.data, created = excluded.created',
        month,
        JSON.stringify(data),
        now()
      );
    },
    report(month) {
      const r = one('SELECT * FROM report WHERE month = ?', month);
      return r ? {...JSON.parse(r.data), saved: new Date(Number(r.created)).toISOString()} : null;
    },
    reports: () =>
      rows('SELECT month, data, created FROM report ORDER BY month DESC LIMIT 36').map((r) => ({
        ...JSON.parse(r.data),
        saved: new Date(Number(r.created)).toISOString()
      }))
  };
}
