# 無料版と有料版（v0.34.0〜）

パソコンのアプリ（Electron）だけの仕組み。iPad のアプリ（`src/local/runtime.js`）は `ctx.plan` を作らないので、制限はかからない。

## 決まり

|                                                               | 無料版   | 有料版   |
| ------------------------------------------------------------- | -------- | -------- |
| 入れた資料（`source` が `note`・`export` 以外）               | 3 つまで | 制限なし |
| ノート（`source = 'note'`）                                   | 3 つまで | 制限なし |
| 大学の LMS からの自動の取り込み（同期のジョブ・スケジューラ） | 使えない | 使える   |

- 数えないもの：状態が `removed`・`trashed`・`replaced` の資料、書き出した PDF（`export`）
- 数を超えて持っているもの（有料版の期限が切れたときなど）は、そのまま使える。新しく増やすときだけ止める（Goodnotes と同じ考え方）
- 止める場所
  - `FileManager.addOwn`（ファイルを追加・ドラッグ・取り込みフォルダ・ノートを作る）：`plan.check('materials' | 'notes')` が例外を投げる
  - 自分のフォルダの読み直し（`folders.scan`）：数を超えた新しいファイルは記録しない（ファイルは消さない。戻りの `limited` に数）
  - 同期のジョブ（`jobs.js`）：`{status: 'plan-required'}` を返し、画面が知らせる。スケジューラは同期を積まない
- 文章：`src/shared/plan.js` の `LIMIT_MESSAGE`

## コード

- 形：`PN1-` のあとに base32（`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`。I・O・0・1 は使わない）。5 字ごとのハイフン・空白・小文字は読み替える
- 中身：版（1 バイト。いまは 1）・番号（4 バイト）・期限（1970-01-01 からの日数。4 バイト）の 9 バイトと、その Ed25519 の署名（64 バイト）
- 期限：その日の終わり（UTC）まで使える
- アプリは `src/main/plan.js` の `PLAN_PUBLIC_KEY`（公開鍵。base64 の 32 バイト）で署名を確かめるだけ。どこにも問い合わせない
- `PLAN_PUBLIC_KEY` が `null` のあいだは、制限をかけない（v0.34.0 はこの状態）
- 入れたコードは設定 `plan.code` に保存する（ほかの端末へも同期する）

### 開発者の手順（自分の Mac で）

```bash
node scripts/plan-code.mjs init
```

秘密鍵を `~/.daigaku-note/plan-key.pem` に作り、公開鍵を表示する。公開鍵を `src/main/plan.js` の `PLAN_PUBLIC_KEY` に入れて版を上げると、その版から制限が始まる。
秘密鍵はリポジトリにも GitHub Actions にも入れない（このリポジトリは公開）。なくすと新しいコードを作れない。

```bash
node scripts/plan-code.mjs issue --days 30
```

30 日使えるコードを表示する（`--until 2027-03-31` で日付を指定できる）。

```bash
node scripts/plan-code.mjs check PN1-…
```

コードを確かめる。

## 支払い

Stripe の Payment Link で受け、開発者がコードを作ってメールで送る（サーバーがないので、いまは手で）。
Payment Link の URL を `src/main/plan.js` の `PLAN_BUY_URL` に入れると、設定 → 情報 →「プラン」に「有料版を買う」が出る。

## 限界

- このリポジトリは公開で、確かめるのはアプリの中だけなので、自分で作り直したアプリでは制限を外せる。
  本気で守るには、サーバーで確かめる仕組み（Stripe の Webhook でコードを出す・ときどき問い合わせる）が要る
- コードを人に渡すと、その人も使える（番号ごとに止める仕組みはまだない）
