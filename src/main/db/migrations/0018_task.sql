-- パレットノート 0018：課題と締め切り（v0.40.0。docs/SPEC.md §8.7）。自分で入れるか、資料の本文から見つけた候補を足す。
-- LMS の課題（中身・提出状況・成績）は読まない（§6.12）。行ごとの同期でほかの端末へも送る
-- due：締め切りの日（YYYY-MM-DD・日本時間）。due_time：時刻（HH:MM。なければ null＝その日のうち）
-- kind：report（レポート）・quiz（小テスト）・exam（試験）・other。done_at：済ませた時刻（null はまだ）
-- source：manual（自分で入れた）・material（資料から見つけた）。from_key：見つけた所の印（同じ候補を 2 度出さない）
CREATE TABLE IF NOT EXISTS task (
  id TEXT PRIMARY KEY,
  course_id TEXT,
  round_id TEXT,
  title TEXT NOT NULL,
  due TEXT NOT NULL,
  due_time TEXT,
  kind TEXT NOT NULL DEFAULT 'report',
  note TEXT NOT NULL DEFAULT '',
  done_at TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  from_key TEXT,
  material_id TEXT,
  page INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_due ON task(due);
CREATE INDEX IF NOT EXISTS task_course ON task(course_id);

CREATE TRIGGER IF NOT EXISTS cl_task_insert AFTER INSERT ON task WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('task', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('task', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_task_update AFTER UPDATE ON task WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('task', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('task', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_task_delete AFTER DELETE ON task WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('task', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('task', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;
