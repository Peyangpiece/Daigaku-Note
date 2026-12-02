-- パレットノート 0016：行ごとの変更の記録（docs/SYNC.md §16。パソコンと iPad で書いたものを、行ごとにそろえる）
-- change_log：この端末で変えた行（表・主キー・u（書いた）か d（消した）・時刻）。送ったら古いものから消してよい
-- row_clock：行ごとの、最後に変えた時刻と端末（新しいほうを残すために比べる。ほかの端末から受けたものも入れる）
-- トリガの中の書き込みは ON CONFLICT … DO UPDATE で（INSERT OR REPLACE は、外の文の衝突の決まりで上書きされる）
-- sync_meta：この端末の番号（device）・ほかの端末の変更を当てている間（applying = '1'。そのあいだは記録しない）など
CREATE TABLE IF NOT EXISTS change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl TEXT NOT NULL,
  pk TEXT NOT NULL,
  op TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS row_clock (
  tbl TEXT NOT NULL,
  pk TEXT NOT NULL,
  at TEXT NOT NULL,
  dev TEXT,
  PRIMARY KEY (tbl, pk)
);
CREATE TABLE IF NOT EXISTS sync_meta (
  k TEXT PRIMARY KEY,
  v TEXT
);

CREATE TRIGGER IF NOT EXISTS cl_term_insert AFTER INSERT ON term WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('term', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('term', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_term_update AFTER UPDATE ON term WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('term', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('term', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_term_delete AFTER DELETE ON term WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('term', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('term', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_connection_insert AFTER INSERT ON connection WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('connection', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('connection', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_connection_update AFTER UPDATE ON connection WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('connection', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('connection', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_connection_delete AFTER DELETE ON connection WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('connection', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('connection', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_course_insert AFTER INSERT ON course WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('course', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('course', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_course_update AFTER UPDATE ON course WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('course', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('course', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_course_delete AFTER DELETE ON course WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('course', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('course', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_round_insert AFTER INSERT ON round WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('round', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('round', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_round_update AFTER UPDATE ON round WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('round', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('round', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_round_delete AFTER DELETE ON round WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('round', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('round', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_round_note_insert AFTER INSERT ON round_note WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('round_note', NEW.round_id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('round_note', NEW.round_id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_round_note_update AFTER UPDATE ON round_note WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('round_note', NEW.round_id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('round_note', NEW.round_id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_round_note_delete AFTER DELETE ON round_note WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('round_note', OLD.round_id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('round_note', OLD.round_id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_material_insert AFTER INSERT ON material WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('material', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('material', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_material_update AFTER UPDATE ON material WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('material', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('material', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_material_delete AFTER DELETE ON material WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('material', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('material', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_annotation_insert AFTER INSERT ON annotation WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('annotation', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('annotation', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_annotation_update AFTER UPDATE ON annotation WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('annotation', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('annotation', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_annotation_delete AFTER DELETE ON annotation WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('annotation', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('annotation', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_bookmark_insert AFTER INSERT ON bookmark WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('bookmark', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('bookmark', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_bookmark_update AFTER UPDATE ON bookmark WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('bookmark', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('bookmark', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_bookmark_delete AFTER DELETE ON bookmark WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('bookmark', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('bookmark', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_quiz_insert AFTER INSERT ON quiz WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('quiz', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('quiz', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_quiz_update AFTER UPDATE ON quiz WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('quiz', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('quiz', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_quiz_delete AFTER DELETE ON quiz WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('quiz', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('quiz', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_question_insert AFTER INSERT ON question WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('question', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('question', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_question_update AFTER UPDATE ON question WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('question', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('question', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_question_delete AFTER DELETE ON question WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('question', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('question', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_attempt_insert AFTER INSERT ON attempt WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('attempt', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('attempt', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_attempt_update AFTER UPDATE ON attempt WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('attempt', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('attempt', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_attempt_delete AFTER DELETE ON attempt WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('attempt', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('attempt', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_srs_insert AFTER INSERT ON srs WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('srs', NEW.question_id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('srs', NEW.question_id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_srs_update AFTER UPDATE ON srs WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('srs', NEW.question_id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('srs', NEW.question_id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_srs_delete AFTER DELETE ON srs WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('srs', OLD.question_id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('srs', OLD.question_id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_skin_template_insert AFTER INSERT ON skin_template WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('skin_template', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('skin_template', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_skin_template_update AFTER UPDATE ON skin_template WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('skin_template', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('skin_template', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_skin_template_delete AFTER DELETE ON skin_template WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('skin_template', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('skin_template', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_sticker_insert AFTER INSERT ON sticker WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('sticker', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('sticker', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_sticker_update AFTER UPDATE ON sticker WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('sticker', NEW.id, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('sticker', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_sticker_delete AFTER DELETE ON sticker WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('sticker', OLD.id, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('sticker', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_settings_insert AFTER INSERT ON settings WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('settings', NEW.key, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('settings', NEW.key, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_settings_update AFTER UPDATE ON settings WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('settings', NEW.key, 'u', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('settings', NEW.key, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;

CREATE TRIGGER IF NOT EXISTS cl_settings_delete AFTER DELETE ON settings WHEN (SELECT v FROM sync_meta WHERE k = 'applying') IS NOT '1'
BEGIN
  INSERT INTO change_log (tbl, pk, op, at) VALUES ('settings', OLD.key, 'd', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT INTO row_clock (tbl, pk, at, dev) VALUES ('settings', OLD.key, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT v FROM sync_meta WHERE k = 'device'))
    ON CONFLICT (tbl, pk) DO UPDATE SET at = excluded.at, dev = excluded.dev;
END;
