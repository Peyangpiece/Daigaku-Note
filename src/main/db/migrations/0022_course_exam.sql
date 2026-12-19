-- パレットノート 0022：フォルダ・授業の試験日（v0.44.1）。ホームの「試験まで」の付箋とフォルダの画面に、あと何日かを出す
ALTER TABLE course ADD COLUMN exam_date TEXT;
