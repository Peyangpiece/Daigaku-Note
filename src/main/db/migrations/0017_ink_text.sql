-- パレットノート 0017：手書きの文字（v0.33.0。ページごとに、ペンの線を読み取った文字。資料をまたいで探すときに使う）
-- id：注釈の鍵（sha256）と ':' とページの番号。sig：読み取ったときのペンの線のしるし（線の id と更新の時刻から作る。変わったら読み直す）
-- iPad・Mac が読み取り（Apple の文字認識）、行ごとの同期でほかの端末（Windows など）へも送る
CREATE TABLE IF NOT EXISTS ink_text (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  page INTEGER NOT NULL,
  sig TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ink_text_file ON ink_text(sha256, page);

CREATE TRIGGER IF NOT EXISTS cl_ink_text_insert AFTER INSERT ON ink_text WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('ink_text', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('ink_text', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_ink_text_update AFTER UPDATE ON ink_text WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('ink_text', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('ink_text', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_ink_text_delete AFTER DELETE ON ink_text WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('ink_text', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('ink_text', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;
