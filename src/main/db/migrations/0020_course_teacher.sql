-- パレットノート 0020：授業の担当教員（v0.42.0。docs/SPEC.md §8.9）。自分で入れるか、同じ大学の候補から選ぶ
ALTER TABLE course ADD COLUMN teacher TEXT;
