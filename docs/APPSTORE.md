# App Store で配る（iPad・Mac）

iPad 版（`ipad/`。Capacitor・バンドル ID `jp.daigakunote.ipad`）を App Store に出す。いまは TestFlight で配っている。
包み（ビルド）は、版を上げて公開するたびに `.github/workflows/ipad.yml` が作って App Store Connect に送る（TestFlight に出る）。
App Store に出すのは、そのビルドを選んで審査に出すだけ。提出はローカルの Claude Code のスキル `appstore-release`（`.claude/skills/appstore-release/SKILL.md`）が、内蔵ブラウザで App Store Connect を操作して行う。

- App Store Connect のアプリ：「パレットノート」（App Apple ID `6832889743`）<https://appstoreconnect.apple.com/apps/6832889743/distribution>
- Mac 版（Mac App Store）は、iPad と同じアプリに macOS を足して出す（ユニバーサル購入）。下の「Mac App Store」

## 有料版の扱い（審査の決まり 3.1.1）

App Store では、アプリの中の機能を有料で開けるのは、原則 Apple のアプリ内課金だけ。外の支払い（Stripe）や招待コードで開けると、審査で断られるおそれが高い。
そこで **App Store 版の iPad では、有料版を買う・招待コードを入れる画面を出さない**（v0.44.3 の時点で、そうなっている）：

- 設定の「プラン」はパソコンだけ（`data-pc-only`）。iPad のアプリには `plan` がない（`state.plan` が null）ので、資料・ノートの数の制限もかからない（`main/plan.js`）
- 初回の手順の「招待コード」も、`plan` がないので出ない（`views/setup.js`）
- 審査の説明でも、有料版・外の支払いには触れない（触れると「外の支払いへ案内している」と見られる）
- 試験中（α 版）の表示、ショップの有料の品（円の値段の付いた品）と「デモ決済」、利用規約の有料版・有料の品の文も出さない（v0.46.2。`profile.js` の `appStoreEdition`。審査の決まり 2.2〔試験版は出せない〕・3.1.1）

設定 → データ の「使っている量（無料版・有料版）」は、同期のサーバーの置き場の大きさの表示。買う画面へは案内していない。

**例外はライト**（同期の容量 5 GB。Apple のアプリ内課金。`docs/PLAN.md`「ライト」）：設定 → データ の「プラン」に出してよい。Stripe・招待コード・サイトの値段は、これまでどおり出さない。

- 初めて出すときは、サブスクリプションの商品を、アプリの版といっしょに審査に出す（版のページの「App 内課金とサブスクリプション」で選ぶ）
- 掲載の「説明」の終わりに、自動更新の条件と、利用規約（Apple 標準の使用許諾契約。<https://www.apple.com/legal/internet-services/itunes/dev/stdeula/>）・プライバシーポリシーのリンクを書く

## 初めて出すとき（スキルが案内する。本人がすること）

| 項目                         | 入れるもの                                                                                                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| カテゴリ                     | 教育（サブ：仕事効率化）                                                                                                                                                               |
| 価格                         | 無料。配る地域：日本（ほかも出すなら選ぶ）                                                                                                                                             |
| 年齢区分                     | 質問に答える。暴力・性的な表現などはすべて「なし」。AI が答える機能（AI ペン）はある。ほかの人とやりとりする機能はない。外のウェブを自由に見る機能はない。結果は 4+ の見込み           |
| プライバシーポリシーの URL   | <https://daigakunote.com/privacy.html>                                                                                                                                                 |
| サポートの URL               | <https://github.com/Peyangpiece/Daigaku-Note/issues>                                                                                                                                   |
| マーケティングの URL（任意） | <https://daigakunote.com>                                                                                                                                                              |
| 著作権                       | © 2026 Hiroki Oya                                                                                                                                                                     |
| スクリーンショット           | iPad 13 インチの枠に `docs/appstore-screenshots/` の 4 枚（2752×2064。上から 1→4）                                                                                                     |
| 暗号化（輸出の確認）         | 「暗号を使う」＝はい。使うのは標準の暗号（HTTPS と、データを守るための XChaCha20-Poly1305）だけで、免除の対象。画面の質問に沿って答え、分からなければ本人が Apple の説明を読んで決める |

### App のプライバシー（App Store の「プライバシーの栄養ラベル」）

`site/privacy.html` に合わせた答えの案。最後は本人が確かめて決める。

| データ                                                           | 集める？                                                                                                                                         | 理由・メモ                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| メールアドレス                                                   | はい（任意。同期のアカウントを作ったときだけ）。本人と結び付く。目的：アプリの機能                                                               | 同期のサーバーのアカウント                                                         |
| ユーザーのコンテンツ（資料・ノート・書き込み）                   | 同期は端末で暗号化して送り、開発者は読めない（エンドツーエンドの暗号化）。Apple の決まりでは、開発者が読めない形で送るものは「集める」に入らない | `docs/SYNC.md`                                                                     |
| その他のユーザーコンテンツ（授業名・担当教員・教室・時間割の型） | はい（設定で止められる）。本人と結び付かない。目的：アプリの機能                                                                                 | 同じ大学の候補。だれのものか分からない形で送る                                     |
| AI ペンで聞いた内容                                              | 本人の Anthropic の API キーで、端末から Anthropic へ直接送る。開発者のサーバーは通らない                                                        | 念のため「その他のユーザーコンテンツ・結び付かない・アプリの機能」と答える案もある |
| 購入履歴（ライトの取引の番号と期限）                             | はい（申し込んだときだけ）。本人と結び付く。目的：アプリの機能                                                                                   | 案。同期のアカウントを 5 GB にするため。本人が確かめて決める                       |
| 使い方・診断・広告の追跡                                         | いいえ                                                                                                                                           | 解析・広告の SDK は入れていない                                                    |

### 審査の人への説明（App Review Information → Notes。英語）

```
Palette Note is a note app for university students and adult learners: annotate PDFs, organize files by course, timetable/attendance, deadlines and quizzes.

- No sign-in is required. Open the app, tap "+ フォルダを追加" (Add folder), create a folder, then add a PDF to try the pen, marker and hide-text tools.
- An account is optional and only used to sync between the user's own iPad and computer (data is end-to-end encrypted).
- Importing from a university LMS works only in the desktop app, so it is not available on iPad.
- The AI pen uses the user's own Anthropic API key entered in Settings. Without a key, the AI features stay disabled and show a message.
- The app is free. The only purchase is "ライト" (Lite), an auto-renewable monthly subscription that raises the optional sync storage from 200 MB to 5 GB. No other feature is locked.
- To find it: Settings (設定) > Data (データ) > Plan (プラン). Create a sync account first in the card next to it (any email address and a passphrase of 10+ characters; no email is sent), because the storage belongs to that account.
```

サインインの情報（デモアカウント）は要らない（「Sign-in required」の印を外す）。

## 掲載の文（日本語。App Store Connect の「App 情報」と、版ごとの欄にそのまま貼る）

- **名前**（30 字まで）：パレットノート
- **サブタイトル**（30 字まで）：PDF に書き込める大学ノート
- **プロモーション用テキスト**（170 字まで。審査なしで変えられる）：
  授業の PDF に、ペン・マーカー・文字隠しで書き込み。時間割と出席、課題の締め切り、試験までの日数と勉強時間まで、ひとつのノートでまとめて管理できます。
- **キーワード**（100 字まで。読点ではなく半角カンマで区切る）：
  `大学,ノート,PDF,時間割,出席,課題,暗記,勉強,資格,手書き,授業,復習,クイズ,赤シート`
- **説明**：

```
パレットノートは、授業や講座の資料に書き込み、時間割・出席・締め切りまでまとめて管理できるノートアプリです。フォルダに資料を入れておけば、PDF に直接書き込んで、そのまま復習にも使えます。

■ PDF にそのまま書き込む
・ボールペン・マーカー・文字入れ・メモで、配付資料に直接書き込めます（Apple Pencil の筆圧にも対応）
・「文字隠しペン」で隠した言葉は、赤シートをかぶせると見えなくなり、暗記に使えます
・シールや図、電卓・定規・タイマーなどの文房具も、画面の端から取り出せます

■ 時間割と出席
・授業の曜日、何限まであるか、各時限の時刻を決めて、自分の時間割を作れます
・出席・遅刻・欠席を付けると、あと何回休めるかが分かります。授業が終わるころに出席を付けるよう知らせます

■ 締め切り・試験・勉強時間
・課題を締め切りと一緒に入れると、前の日の夜と当日の朝に知らせます
・試験日を入れると、ホームに「あと何日」を出します
・資料を開いて勉強した時間を自動で記録し、今日・今週の合計と 7 日のグラフを出します

■ 資料を整理してさがす
・フォルダの中に、付箋ごとに資料を並べます
・資料の名前・本文・書き込みをまとめて探せます

■ 復習とクイズ
・文字隠しペンで隠した言葉から、穴埋めの問題を作れます
・自分の AI（Claude の API キー）を設定すると、AI ペンで囲んだ所について質問できます

■ そのほか
・着せ替えで、フォルダや付箋の色・柄を変えられます
・アカウントを作ると、パソコンと iPad で同じデータを使えます（同期。データは端末で暗号化して送ります）

■ ライト（月ごとの自動更新サブスクリプション）
・すべての機能を無料で使えます。ライトにすると、同期の容量が 200 MB から 5 GB に増えます
・料金は Apple アカウントに請求します。更新日の 24 時間前までに解約しなければ、自動で更新します
・解約は、Apple アカウントのサブスクリプションの画面でできます

利用規約（Apple 標準の使用許諾契約）：https://www.apple.com/legal/internet-services/itunes/dev/stdeula/
プライバシーポリシー：https://daigakunote.com/privacy.html
```

- **この版の新機能**（2 回目から。初めての提出では出ない）：その版の `CHANGELOG.md` の節から、iPad に関係のあるものを短く

## 2 回目から（新しい版）

版を上げて公開すると、`ipad.yml` がその版のビルドを App Store Connect に送る（10〜30 分で「処理済み」になる）。
スキルが「＋」で新しい版（`package.json` の版と同じ番号）を作り、そのビルドを選び、「この版の新機能」を入れて、本人の「はい」のあと審査に出す。
審査は多くの場合 1〜2 日。通ると、選んだ方法（手動・自動）で公開される。

## Mac App Store

### アプリの作り（v0.45.0 から）

Mac App Store の版は、Releases の Mac 版（Developer ID で署名・公証した .dmg）とは別に、`release.yml` の `mas` のジョブが作る（.pkg）。

- **1 つのアプリとして出す（ユニバーサル購入）**：バンドル ID を iPad 版と同じ `jp.daigakunote.ipad` にする。App Store Connect の iPad のアプリに macOS を足すだけで、名前・説明・プライバシーの答えは iPad と共通になる。Releases の Mac 版（`jp.daigakunote.app`）とは別のアプリなので、両方を入れても混ざらない（データの場所も別）
- **App Sandbox の中で動く**（`build/entitlements.mas.plist`）。使うのは、サーバーへの接続・スマホから写真を受ける受け口・本人が選んだファイルとフォルダ・「ダウンロード」（自動の取り込み）だけ
- **App Store の版で止めるもの**（`process.mas`。`src/main/mas.js`）

| 機能                                   | App Store の版                                                                                           | 理由                                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 自分で更新する（`updater.js`）         | 止める。App Store が更新する                                                                             | サンドボックスの中からアプリを入れ替えられない                            |
| パソコンの起動時に開く                 | 出さない                                                                                                 | サンドボックスのアプリは別の仕組みが要る                                  |
| 大学の LMS との連携                    | 出さない（`profile.js` の `appStore`）                                                                   | ログインに使うブラウザを後からダウンロードして動かすので、審査で通らない  |
| ライト（同期の容量）                   | 出す（Apple のアプリ内課金）                                                                             | `docs/PLAN.md`「ライト」                                                  |
| 有料版の購入・招待コード               | 出さない（`plan` を置かない＝制限なし。iPad と同じ）                                                     | 審査の決まり 3.1.1                                                        |
| Claude Code・Codex でクイズを作る      | 出さない（API キーだけ）                                                                                 | ほかのアプリのコマンドと契約の情報を使えない                              |
| ファイルをコピー（LINE・メールに貼る） | 出さない（ドラッグと「共有…」は使える）                                                                  | コピーに使う `osascript` を動かせない                                     |
| 既定の保存先                           | アプリの入れ物の中の「書類」（`~/Library/Containers/jp.daigakunote.ipad/Data/Documents/パレットノート`） | デスクトップに書けない。設定 → データ →「保存先」で好きなフォルダを選べる |
| 保存先・登録したフォルダ               | 選んだときに「しおり」（security-scoped bookmark）をもらい、起動のたびに開け直す（`mas-bookmarks.json`） | 選んだフォルダしか使えない                                                |

### はじめに本人がすること（Apple と GitHub の側。1 回だけ）

秘密の値（証明書・鍵・パスワード）は本人が扱う。Claude のチャットには貼らない。

1. **証明書を 2 つ作る**（[Certificates](https://developer.apple.com/account/resources/certificates/list) →「＋」）：
   - **Apple Distribution**（アプリの署名）
   - **Mac Installer Distribution**（.pkg の署名）
   - どちらも Mac の「キーチェーンアクセス」→ 証明書アシスタント →「認証局に証明書を要求」で作った CSR を上げ、できた .cer を開いてキーチェーンに入れる
2. **プロビジョニングプロファイルを作る**（[Profiles](https://developer.apple.com/account/resources/profiles/list) →「＋」→ Distribution の **Mac App Store Connect**）：App ID は `jp.daigakunote.ipad`（iPad 版で登録済み）、証明書は 1. の Apple Distribution。名前は「PaletteNote Mac App Store」など。ダウンロードする（.provisionprofile）
3. **証明書を 1 つの .p12 に書き出す**：キーチェーンアクセスの「自分の証明書」で、Apple Distribution と Mac Installer Distribution の 2 つ（それぞれ秘密鍵ごと）を選び、右クリック →「2 項目を書き出す」→ .p12。パスワードを付ける
4. **GitHub の Secrets に入れる**（リポジトリの Settings → Secrets and variables → Actions。値は本人が入れる）：
   - `MAS_P12`：3. の .p12 を base64 にしたもの（ターミナルで `base64 -i 書き出した.p12 | pbcopy` を実行して貼る）
   - `MAS_P12_PASSWORD`：3. のパスワード
   - `MAS_PROVISION_PROFILE`：2. の .provisionprofile を base64 にしたもの（`base64 -i ダウンロードした.provisionprofile | pbcopy`）
   - App Store Connect の API キー（`APPSTORE_API_KEY_ID`・`APPSTORE_API_ISSUER_ID`・`APPSTORE_API_KEY_P8`）は iPad 版のものをそのまま使う
5. **App Store Connect で macOS を足す**：「アプリ」→ パレットノート → 左の「＋」（プラットフォームを追加）→ macOS。ユニバーサル購入になる
6. 次に版を上げて公開すると、`mas` のジョブが .pkg を作って App Store Connect に送る。そのあとは `appstore-release` のスキル（Mac の手順）で審査に出す

Secrets がないあいだは、`mas` のジョブは署名せずに作って起動だけ確かめる（App Store Connect には送らない）。

### Mac で審査に出すときに入れるもの（iPad と違うところ）

| 項目               | 入れるもの                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| スクリーンショット | Mac の枠（2880×1800）に `docs/appstore-screenshots/mac/` の 4 枚（上から 1→4。ホーム・時間割・授業・PDF に書き込み）                     |
| 審査の人への説明   | 上の英語の説明に 1 行足す：`The Mac App Store version runs in the App Sandbox; university LMS sign-in is not available in this version.` |
| 著作権・URL など   | iPad と共通                                                                                                                              |
