# Microsoft Store で配る（Windows）

Windows 版を Microsoft Store からも配る。Store の版は Microsoft が無料で署名し、Store が更新する。
SmartScreen の警告は出ない。GitHub の Releases の .exe（署名なし）は、これまでどおり配る。

## 仕組み

- **形**：MSIX（electron-builder の `appx`）。`electron-builder.yml` の `appx` の節。タイルの絵は `build/appx`（`node scripts/appx-assets.mjs` で作る。元は `brand/source/icon-win.svg`・`icon-small.svg`）
- **作る所**：`.github/workflows/release.yml` の `store` のジョブ。版を上げて公開するたびに作り、その実行の Artifacts の **daigaku-note-store** に置く（90 日）。Releases には入れない（Releases の 12 個のファイルは変わらない）。ここでは署名しない（パートナーセンターに上げると Microsoft が署名する）
- **名前と発行者**：パートナーセンターで決まる 3 つの値を、リポジトリの変数から渡す。まだないときは試験用の値で作れるかだけ確かめ、Artifacts は **daigaku-note-store-test** になる（これは Store に上げられない）
- **アプリの中**：Store の版（`process.windowsStore`）では、自分で更新しない（`src/main/updater.js`）。「パソコンの起動時に開く」は出さない（MSIX の中ではレジストリの登録が効かないため。`src/main/ipc/common.js` の `loginItem`）
- **動作の確認**：`.github/workflows/msix-check.yml` が、試験用の証明書で署名した MSIX を Windows に入れて `--self-test` を動かす（データの保存・SQLite・秘密の暗号化・LMS 用のブラウザ）

## 初めて出すまで（本人がすること）

1. **開発者の登録**：<https://developer.microsoft.com/microsoft-store/register> から「個人（Individual）」で登録する。個人は無料（2025 年 9 月から）。個人の Microsoft アカウントと、本人の確認（身分証）が要る
2. **名前を取る**：パートナーセンター → 「アプリとゲーム」→「新しい製品」→「MSIX または PWA アプリ」で「パレットノート」を予約する
3. **3 つの値を写す**：その製品の「製品の管理」→「製品 ID」に出る次の値を、GitHub のリポジトリの Settings → Secrets and variables → Actions → **Variables** に入れる（秘密ではないので Variables。Claude に値を伝えて入れてもらってもよい）

   | パートナーセンターの表示                     | リポジトリの変数               |
   | -------------------------------------------- | ------------------------------ |
   | Package/Identity/Name                        | `STORE_IDENTITY_NAME`          |
   | Package/Identity/Publisher（`CN=` で始まる） | `STORE_PUBLISHER`              |
   | Package/Properties/PublisherDisplayName      | `STORE_PUBLISHER_DISPLAY_NAME` |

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
版の番号は package.json の版（0.42.5 なら 0.42.5.0）。Store は前に出した版より大きい番号しか受け付けない。

## 気を付けること

- 有料プラン（Stripe）はそのまま使える。Microsoft Store の決まり（Store Policies 10.8）で、パソコン向けのゲーム以外のアプリは、定期の支払いも自分の決済（第三者の安全な決済）を使ってよい。ただし、提出のときにパートナーセンターで第三者の決済を使うと申告し、支払いの画面で決済の会社（Stripe）が分かるようにする（<https://learn.microsoft.com/windows/apps/publish/store-policies>）
- 同じパソコンに .exe の版と Store の版の両方を入れると、別のアプリとして並ぶ。設定などのデータの置き場所が分かれることがあるので、乗り換えるときはサーバーの同期で引き継ぐ
