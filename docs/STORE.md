# Microsoft Store で配る（Windows）

Windows 版を Microsoft Store からも配る。Store の版は Microsoft が無料で署名し、Store が更新する。
SmartScreen の警告は出ない。GitHub の Releases の .exe（署名なし）は、これまでどおり配る。

## 仕組み

- **形**：MSIX（electron-builder の `appx`）。`electron-builder.yml` の `appx` の節。タイルの絵は `build/appx`（`node scripts/appx-assets.mjs` で作る。元は `brand/source/icon-win.svg`・`icon-small.svg`）
- **作る所**：`.github/workflows/release.yml` の `store` のジョブ。版を上げて公開するたびに作り、その実行の Artifacts の **daigaku-note-store** に置く（90 日）。Releases には入れない（Releases の 12 個のファイルは変わらない）。ここでは署名しない（パートナーセンターに上げると Microsoft が署名する）
- **名前と発行者**：パートナーセンターの「製品 ID」の 3 つの値を `electron-builder.yml` の `appx` に書いてある（Package/Identity/Name `HirokiOya.632193E047519`（v0.43.3 から。パートナーセンターがはじめの提出で求めた名前）、Publisher `CN=B3D66C6F-2D78-403F-B35D-7184AC508457`、PublisherDisplayName `Hiroki Oya`。秘密ではない）。製品は「パレットノート」（Store ID `9N3CK655VKP2`、<https://apps.microsoft.com/detail/9N3CK655VKP2>。前に作った「Palette Note」〔9NWKDLC4MJ0G〕は別の製品で使わない）。パッケージの表示名（`displayName`）の「パレットノート」は、パートナーセンターの「Manage app names」で予約した名前のどれかと同じにする
- **アプリの中**：Store の版（`process.windowsStore`）では、自分で更新しない（`src/main/updater.js`）。「パソコンの起動時に開く」は出さない（MSIX の中ではレジストリの登録が効かないため。`src/main/ipc/common.js` の `loginItem`）
- **動作の確認**：`.github/workflows/msix-check.yml` が、試験用の証明書で署名した MSIX を Windows に入れて `--self-test` を動かす（データの保存・SQLite・秘密の暗号化・LMS 用のブラウザ）

## 初めて出すまで（本人がすること）

1. **開発者の登録**：<https://developer.microsoft.com/microsoft-store/register> から「個人（Individual）」で登録する。個人は無料（2025 年 9 月から）。個人の Microsoft アカウントと、本人の確認（身分証）が要る
2. **名前を取る**：パートナーセンター → 「アプリとゲーム」→「新しい製品」→「MSIX または PWA アプリ」で名前を予約する（「Palette Note」で予約済み）
3. **済み**：開発者の登録（個人）・名前「Palette Note」の予約・製品 ID の値（上の「名前と発行者」）。日本語の名前「パレットノート」も「Manage app names」で予約しておく（パッケージの表示名と同じ名前が要る）
4. **包みを作る**：次に版を上げて公開すると `store` のジョブが本物の値で作る。すぐ欲しいときは Actions の「Release」を「Releases に公開する」に印を付けずに動かす（作るだけ。公開はしない）。実行の画面の Artifacts から **daigaku-note-store** をダウンロードして展開すると `.appx` が入っている
5. **提出**：パートナーセンターの製品で「提出を開始」し、次を入れる
   - 価格と使える国・地域：無料。日本（ほかの国も出すなら選ぶ）
   - プロパティ：カテゴリは「教育」。プライバシーポリシーの URL は <https://daigakunote.com/privacy.html>
   - 年齢区分：アンケートに答える（暴力・課金などの質問。アプリ内の購入〔Stripe の有料プラン〕はある、と答える）
   - パッケージ：手順 4 の `.appx` を上げる。全面的な信頼（`runFullTrust`）の理由を聞かれたら「デスクトップアプリ（Electron）として、保存先のフォルダの PDF を読み書きし、LMS から資料をダウンロードするため」
   - ストアの掲載情報（日本語）：説明・スクリーンショット 1 枚以上（1366×768 以上）・検索の言葉
6. **審査**：数日かかることがある。通ると Store に出る

## 2 回目から

版を上げて公開するたびに Artifacts の **daigaku-note-store** ができる。パートナーセンターで「更新」の提出を作り、パッケージを差し替えて出す。
パソコンの Claude Code から出すこともできる（下の「ローカルから更新する」）。
版の番号は package.json の版（0.42.5 なら 0.42.5.0）。Store は前に出した版より大きい番号しか受け付けない。

## ローカルから更新する（Claude Code のチャットで）

パソコンの Claude Code で「Store 版を更新して」と言うと、スキル `store-update`（`.claude/skills/store-update/SKILL.md`）が
`scripts/store-publish.mjs` を動かす。GitHub から版の包み（Artifacts の **daigaku-note-store**）を取ってきて、
Microsoft Store Developer CLI（`msstore`）で「前に出した提出を写した新しい提出」を作り、包みを差し替えて審査に出す。
説明文・画像・価格・年齢区分は前のまま（Store の CLI は無料の製品の更新だけに使える。パレットノートは Store では無料）。

### はじめに 1 度だけ（本人がすること）

1. **gh（GitHub CLI）**：<https://cli.github.com/> から入れ、`gh auth login` でログインする（包みを取ってくるのに使う）
2. **msstore**（Microsoft Store Developer CLI。.NET 9 のランタイムが要る）
   - Mac：.NET 9 のランタイムを入れてから `brew install microsoft/msstore-cli/msstore-cli`
   - Windows：`winget install Microsoft.DotNet.DesktopRuntime.9` のあと `winget install "Microsoft Store Developer CLI"`
3. **パートナーセンターで、CLI が使うアプリ（Microsoft Entra ID のアプリ）を作る**
   - パートナーセンターに Entra ID のテナントがつながっている必要がある。なければ、パートナーセンターの設定で新しく作るか、持っているものをつなぐ
   - 右上の歯車 →「アカウントの設定」→「ユーザー管理」→「Microsoft Entra アプリケーション」で、アプリを作って（または足して）役割を **Manager** にする
   - そのアプリの「キー」を作る（クライアントシークレット。作った時だけ表示されるので、その場で次の手順に使う）
   - 次の 4 つを控える：テナント ID・クライアント ID・クライアントシークレット・販売者 ID（「アカウントの設定」→「法的情報」の「開発者」などに出ている Seller ID）
4. **msstore に入れる**：自分の端末のターミナルで `msstore reconfigure` を打ち、聞かれた値を入れる
   （`msstore reconfigure --tenantId … --sellerId … --clientId … --clientSecret …` でもよい）。
   シークレットはチャットに貼らない・リポジトリに置かない
5. **確かめる**：`node scripts/store-publish.mjs --check` で「準備はできています」と出ればよい

### 使い方

| したいこと                                            | コマンド（Claude Code に頼めば打ってくれる）      |
| ----------------------------------------------------- | ------------------------------------------------- |
| package.json の版を出して審査に出す                   | `node scripts/store-publish.mjs`                  |
| 版を指定する                                          | `node scripts/store-publish.mjs --version 0.44.2` |
| 下書きにする（What's new などを直してから自分で出す） | `node scripts/store-publish.mjs --draft`          |
| いまの提出の様子を見る                                | `node scripts/store-publish.mjs --status`         |

- 審査中の提出があるあいだは、新しい提出を作れない。終わってから出す
- 包みは 90 日で消える。それより古い版は出せない（新しい版を出す）
- `msstore publish` の `-i` は `.msix` を受けるので、`.appx`（中身は同じ形）を `.msix` の名前にして渡している。受けなかったときは `--as-appx` でもとの名前のまま渡す

## 気を付けること

- 有料プラン（Stripe）はそのまま使える。Microsoft Store の決まり（Store Policies 10.8）で、パソコン向けのゲーム以外のアプリは、定期の支払いも自分の決済（第三者の安全な決済）を使ってよい。ただし、提出のときにパートナーセンターで第三者の決済を使うと申告し、支払いの画面で決済の会社（Stripe）が分かるようにする（<https://learn.microsoft.com/windows/apps/publish/store-policies>）
- 同じパソコンに .exe の版と Store の版の両方を入れると、別のアプリとして並ぶ。設定などのデータの置き場所が分かれることがあるので、乗り換えるときはサーバーの同期で引き継ぐ
