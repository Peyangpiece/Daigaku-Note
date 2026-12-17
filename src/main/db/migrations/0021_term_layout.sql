-- パレットノート 0021：時間割の型（v0.43.0。docs/SPEC.md §8.8）。学期ごとに、授業の曜日（5：月〜金・6：月〜土）・
-- 何限まで（1〜7）・各時限の終わりの時刻（{時限: 'HH:MM'}。始まりは periods_json）。どれも空なら決めていない
ALTER TABLE term ADD COLUMN days INTEGER;
ALTER TABLE term ADD COLUMN period_count INTEGER;
ALTER TABLE term ADD COLUMN period_ends_json TEXT;
