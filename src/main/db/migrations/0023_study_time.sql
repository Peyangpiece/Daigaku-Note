-- パレットノート 0023：勉強時間の記録（v0.44.2。shared/study.js）。資料を開いて読んだり書いたり、クイズを解いたりしていた時間を、
-- 日ごと・フォルダ（授業）ごと・端末ごとに秒で足していく。id は「日付:フォルダの id:端末の番号」
-- （端末ごとに分けるので、パソコンと iPad で同じ日に勉強しても、同期で片方が消えない。合計は足して出す）。
-- course_id が '' のものは、フォルダの決まらない時間（今日の復習など）
CREATE TABLE IF NOT EXISTS study_time (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  course_id TEXT NOT NULL,
  device TEXT NOT NULL,
  seconds INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS study_time_day ON study_time(day);
CREATE TRIGGER IF NOT EXISTS cl_study_time_insert AFTER INSERT ON study_time WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('study_time', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('study_time', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_study_time_update AFTER UPDATE ON study_time WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('study_time', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('study_time', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_study_time_delete AFTER DELETE ON study_time WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('study_time', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('study_time', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;
