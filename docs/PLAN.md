# 無料版と有料版（v0.34.0〜。サブスクリプションは v0.35.0〜）

パソコンのアプリ（Electron）だけの仕組み。iPad のアプリ（`src/local/runtime.js`）は `ctx.plan` を作らないので、制限はかからない。

## 決まり

|                                                               | 無料版   | 有料版   |
| ------------------------------------------------------------- | -------- | -------- |
| 入れた資料（`source` が `note`・`export` 以外）               | 3 つまで | 制限なし |
| ノート（`source = 'note'`）                                   | 3 つまで | 制限なし |
| 大学の LMS からの自動の取り込み（同期のジョブ・スケジューラ） | 使えない | 使える   |
| 同期のサーバーに置ける量（docs/SYNC.md §18）                  | 200 MB   | 5 GB     |

- 数えないもの：状態が `removed`・`trashed`・`replaced` の資料、書き出した PDF（`export`）
- 数を超えて持っているもの（有料版の期限が切れたときなど）は、そのまま使える。新しく増やすときだけ止める（Goodnotes と同じ考え方）
- 止める場所
  - `FileManager.addOwn`（ファイルを追加・ドラッグ・取り込みフォルダ・ノートを作る）：`plan.check('materials' | 'notes')` が例外を投げる
  - 自分のフォルダの読み直し（`folders.scan`）：数を超えた新しいファイルは記録しない（ファイルは消さない。戻りの `limited` に数）
  - 同期のジョブ（`jobs.js`）：`{status: 'plan-required'}` を返し、画面が知らせる。スケジューラは同期を積まない
- 文章：`src/shared/plan.js` の `LIMIT_MESSAGE`
- 同期のサーバーの量は、サーバーが決める（アプリの制限とは別。PLAN_BUY_URL がなくてもかかる）。パソコンは有料版の証明をアカウントに渡し、iPad は同じアカウントでログインすれば同じ量を使える

## 有料版になる方法

1. サブスクリプション（月 300 円。Stripe）：支払いが済んだ時点で有料版になり、毎月自動で更新する（下の「サブスクリプション」）
2. 招待コード：開発者が発行する期限付きのコード（下の「コード」）。支払っていない人にも有料版を使ってもらうため

どちらも「期限と署名」だけの証明で、アプリは公開鍵で確かめる。両方あれば、期限の遅い方が効く。

## コード（招待コード）

- 形：`PN1-` のあとに base32（`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`。I・O・0・1 は使わない）。5 字ごとのハイフン・空白・小文字は読み替える
- 中身：版（1 バイト。いまは 1）・番号（4 バイト）・期限（1970-01-01 からの日数。4 バイト）の 9 バイトと、その Ed25519 の署名（64 バイト）
- 期限：その日の終わり（UTC）まで使える
- アプリは `src/main/plan.js` の `PLAN_PUBLIC_KEY`（公開鍵。base64 の 32 バイト）で署名を確かめるだけ。どこにも問い合わせない
- 制限をかけるのは、`PLAN_BUY_URL`（買う場所）と 2 つの公開鍵がそろった版から（v0.34.0〜v0.36.0 は `PLAN_BUY_URL` が `null` なので制限なし。v0.36.1 から制限あり）
- 入れたコードは設定 `plan.code` に保存する（ほかの端末へも同期する）

v0.37.0 から、招待コードは管理者ページ（docs/ADMIN.md）でも発行できる（サーバーの鍵で署名。アプリは v0.37.0 から受け付ける）。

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

## サブスクリプション

Stripe の Payment Link（月 300 円の継続課金）と、Cloudflare Workers のサーバー（`server/plan-worker`。`https://api.daigakunote.com`）で動く。

1. 「有料版にする」：アプリがランダムな番号（`ref`。base64url の 32 字）を作って設定 `plan.pending` に置き、
   `PLAN_BUY_URL?client_reference_id=<ref>` をブラウザで開く
2. 支払いが済むと、Stripe が `https://api.daigakunote.com/done?session_id={CHECKOUT_SESSION_ID}` へ戻す。
   サーバーは Checkout Session を Stripe に聞き、サブスクリプションの `metadata[pn_key]` に `ref` を書き、
   KV（`CLAIMS`）に `claim:<ref>` → サブスクリプションの番号を 7 日だけ置く
3. アプリは `POST /claim {ref}` で聞く（設定の画面を開いているあいだは 4 秒ごと、ふだんは起動の 15 秒後と 6 時間ごと）。
   答えの証明（`token`。期限は今の請求期間の終わりの日）を確かめて、設定 `plan.sub {sub, key: ref, token, status, cancelAtPeriodEnd}` に置く
4. 期限まで 7 日を切ると `POST /renew {sub, key}` で新しい証明をもらう。サーバーは `metadata[pn_key]` と `key` が同じで、
   状態が `active`・`trialing`・`past_due` のときだけ出す。終わっていれば 410（アプリは持っている証明の期限が過ぎたら `plan.sub` を消す）
5. 「サブスクリプションを管理」：`POST /portal {sub, key}` で Stripe のカスタマーポータルの URL をもらって開く（解約・カードの変更）

- サーバーの署名の鍵は招待コードの鍵とは別。秘密鍵は Cloudflare のシークレット `SIGNING_KEY` にだけある（リポジトリに入れない）。
  公開鍵は `PLAN_SERVER_PUBLIC_KEY`
- Stripe のキーは制限付き（Checkout Sessions 読み取り・Subscriptions 書き込み・Customer Portal 書き込み）。シークレット `STRIPE_KEY`
- サーバーに送るのはサブスクリプションの番号と `ref` だけ（資料・ノート・メールアドレスは送らない）

### 開発者の手順

- サーバーを直したら：`cd server/plan-worker && npx wrangler deploy`（Cloudflare のトークンが要る）
- Stripe：Payment Link は「継続（毎月）300 円」、支払い後の移動先を `https://api.daigakunote.com/done?session_id={CHECKOUT_SESSION_ID}` にする。
  カスタマーポータルで「解約」（期間の終わりに）と「支払い方法の更新」を有効にする
- Payment Link の URL を `PLAN_BUY_URL` に入れて版を上げると、その版から制限が始まる

## ライト（App Store の版の有料プラン）

iPad のアプリと Mac App Store の版で売る、月ごとの自動更新サブスクリプション（Apple のアプリ内課金）。値段の予定は月 350 円
（手数料 15% を引いた額が、Stripe の月 300 円の手取りとほぼ同じになる）。App Store の版はもともと資料・ノートの数の制限がないので、増えるのは同期の量だけ。

|                  | 無料     | ライト   |
| ---------------- | -------- | -------- |
| 同期の量         | 200 MB   | 5 GB     |
| 資料・ノートの数 | 制限なし | 制限なし |

- 画面：設定 → データ →「プラン」（`src/renderer/views/lite.js`。決めるのは `src/shared/lite.js`）。値段は App Store が返すものを出す
- 量はアカウントに付くので、同期にログインしてから申し込む。サイトの版で買った有料版・招待コードの量が付いているアカウントには、申し込みを出さない（二重払いを防ぐ）
- アカウントを消してもサブスクリプションは止まらないので、消す前に知らせる
- 窓口は `src/main/ipc/lite.js`。購入の部品（`ctx.lite`）がない版（サイトの版・Microsoft Store の版）では、この画面も、規約のライトの項目も出ない

### 購入の流れ

1. アプリが `/sync/me` で申し込むアカウントの番号（`liteToken`。アカウントごとに決まる UUID）を受け取る。サーバーに Apple の鍵がなければ届かず、申し込みを出さない
2. App Store の購入の画面を、その番号（`appAccountToken`）を付けて開く。iPad は StoreKit 2（`ipad/ios/App/App/LitePlugin.swift`）、Mac は Electron の `inAppPurchase`（`src/main/lite-mac.js`）。続きは同じ `src/main/lite.js`
3. 取引の番号を `POST /sync/lite` で渡す。サーバー（`server/plan-worker/src/apple.js`）は App Store Server API（Get All Subscription Statuses）で Apple に聞き、番号がそのアカウントのものなら 5 GB にする
4. サーバーに届いてから、取引を「済んだ」と App Store に伝える。届かなければ残り、次に開いたときにまた渡す

- 更新・解約・返金：サーバーが、1 日に 1 度と期限が来たとき（同期したとき）に Apple に聞き直す。Apple につながらないあいだは、期限から 3 日まで待つ
- Apple のサーバーからの通知（App Store Server Notifications）は使わない。返金は、最大で 1 日ほど遅れて反映する
- 本番に取引がなければ Sandbox に聞く（TestFlight と App Review の購入は Sandbox）。TestFlight の人は、支払わずに試せる
- 1 つの申し込みは、申し込んだ同期のアカウントだけで使える。同じメールアドレスで作り直したアカウントでは、「購入を復元」で戻る

### 用意（本人がすること。1 回だけ）

1. App Store Connect →「ビジネス」：有料 App の契約に同意し、銀行口座と税の情報を入れる。Small Business Program（手数料 15%）に申し込む
2. パレットノート →「サブスクリプション」：グループ「プラン」と、商品 `jp.daigakunote.ipad.lite.monthly`（1 か月・日本だけ・350 円・表示名「ライト」・説明「同期の容量が 200 MB から 5 GB に増えます」・まとめ買いなし・App Store だけ）を作る（2026-12-25 に作成済み）。アプリの外で買われると同期のアカウントに結び付けられないので、「ストリームライン購入」はオフにする（購入の仕組みが入った版が承認されるまでは、Apple の決まりでオフにできない。承認されたらすぐにする）。審査用のスクリーンショットも入れる
3. 「ユーザとアクセス」→「統合」→「App 内課金」でキーを作り、.p8 を保存する（1 度しか取れない）
4. Cloudflare の Worker `palette-note-plan` →「設定」→「変数とシークレット」に、シークレットで `APPLE_KEY`（.p8 の中身を全部）・`APPLE_KEY_ID`・`APPLE_ISSUER_ID` を入れる。値はチャット・リポジトリに書かない
5. サーバーを deploy する（下の「サーバーを直したら」と同じ）

## 限界

- このリポジトリは公開で、確かめるのはアプリの中だけなので、自分で作り直したアプリでは制限を外せる
- 招待コードを人に渡すと、その人も使える。v0.37.0 から、管理者ページ（docs/ADMIN.md）で番号ごとに止められる（アプリは 1 日に 1 度確かめる）
- サブスクリプションの証明は設定ごと Google ドライブで同期するので、同じ人のほかのパソコンでも有料版になる
