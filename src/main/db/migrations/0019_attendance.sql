-- パレットノート 0019：時間割と出席（v0.41.0。docs/SPEC.md §8.8）。出席は自分で付ける記録（LMS・教務システムからは読まない。§6.12）。
-- course.room：教室（自分で入れる）。course.absence_limit：欠席できる回数（null は学期の回数の 3 分の 1 未満）
-- attendance：授業 1 回ぶんの出席。id は「授業の id:日付」（2 つの端末で同じ回を付けても 1 行になり、新しいほうが残る）
-- status：present（出席）・late（遅刻）・absent（欠席）・cancelled（休講。回数に数えない）
ALTER TABLE course ADD COLUMN room TEXT;
ALTER TABLE course ADD COLUMN absence_limit INTEGER;

CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attendance_course ON attendance(course_id, date);
CREATE TRIGGER IF NOT EXISTS cl_attendance_insert AFTER INSERT ON attendance WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('attendance', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('attendance', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_attendance_update AFTER UPDATE ON attendance WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('attendance', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('attendance', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_attendance_delete AFTER DELETE ON attendance WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('attendance', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('attendance', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;
