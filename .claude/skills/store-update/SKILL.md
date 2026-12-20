---
name: store-update
description: パレットノートの Microsoft Store 版を新しい版に更新する（GitHub の Release のワークフローが作った Store 用の包みを取ってきて、Microsoft Store Developer CLI で提出・審査に出す）。「Store 版を更新して」「マイクロソフトストアに新しい版を出して」「Store の審査の様子は？」と言われたときに使う。
---

# Microsoft Store 版の更新

Store 版は、出したときにしか新しくならない（アプリの自動更新は Store 版では止めてある）。
包みは版を上げて公開するたびに Release のワークフローの `store` のジョブが作り、Artifacts の `daigaku-note-store` に置く（90 日）。
このスキルは `scripts/store-publish.mjs` で、その包みを取ってきて `msstore`（Microsoft Store Developer CLI）で提出する。
くわしい仕組みと準備は `docs/STORE.md` の「ローカルから更新する」。

## 手順

1. **準備を確かめる**：`node scripts/store-publish.mjs --check`
   - 足りないものがあれば、その文をそのまま本人に伝え、`docs/STORE.md`「ローカルから更新する」の手順を案内する。
   - シークレット（クライアントシークレット）をチャットに貼ってもらわない。本人が自分の端末で `msstore reconfigure` を打つ（Claude が値を受け取って打つこともしない）。
2. **出す版を決める**：ふつうは `package.json` の版（既定のブランチの最新）。本人が版を言ったらそれ。
   - いまの提出が審査中なら、新しい提出は作れない（`--status` で確かめる）。審査が終わるのを待つと伝える。
3. **本人に確かめる**：「版 X.Y.Z を Microsoft Store に出し、審査に出します。よいですか？」と聞き、はっきり「はい」をもらってから進める（外に出す操作で、取り消すと審査がやり直しになるため）。
   - 「審査に出す前に見たい」と言われたら `--draft`（下書きにする。パートナーセンターで直して本人が「Submit for certification」を押す）。
4. **出す**：`node scripts/store-publish.mjs --version X.Y.Z`（下書きなら `--draft` を足す）
   - 包みは 200 MB 以上ある。取ってくるのと上げるのに数分かかる。
   - 前に出した提出（説明文・画像・価格・年齢区分）をそのまま写し、包みだけ差し替える。「この版の新機能（What's new）」は前のまま。変えたいときは `--draft` で出してパートナーセンターで直す。
   - `msstore` が `.msix` の拡張子しか受けずに失敗したときは、そのまま `--as-appx` を足して 1 度だけ試す。それでもだめなら、出力を本人に見せて止める。
5. **結果を伝える**：審査は数時間〜3 営業日。結果はメールとパートナーセンターに来る。様子は `node scripts/store-publish.mjs --status`。

## してはいけないこと

- 本人の「はい」なしに審査へ出さない。
- シークレット・トークンをチャット・リポジトリ・ログに出さない。
- パートナーセンターの審査中の提出を、本人に聞かずに消さない・取り消さない。
