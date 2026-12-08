# 裏方部アカウント

公開先は https://account.urakatabu.com。Firebase Hosting サイトは `urakata-account`、プロジェクトは既存LMCと同じ `urakata-app`。既存のFirebase UIDとFirestoreの `users/{uid}` を使用する。

## ログイン

初回またはパスキーが使えない場合は、既存LMCと同じLINE Loginチャネルで本人確認する。登録済みユーザーはログイン直後にパスキーを追加できる。以降のパスキーログインにはLINE SDKを読み込まない。メール認証はこの版の対象外。

ログイン画面は静的HTML、CSSと小さなJavaScriptで表示する。パスキーのライブラリと認証オプションは操作時に並行して読み込む。セッションのない表示とパスキー認証の開始にはFirestoreへの問い合わせがない。既存セッションではユーザー状態と表示名を並行で取得する。

## API

| 操作 | エンドポイント | 認証 |
|---|---|---|
| 現在のログイン状態 | GET /api/v1/session | account専用セッションCookie |
| 既存LMCトークンの確認 | GET /api/v1/identity | urakata-app発行のFirebase IDトークン |
| 初回・再確認 | POST /api/v1/line/sign-in | 既存LINEチャネルのIDトークン |
| パスキー登録 | POST /api/v1/passkeys/register/options、finish | 発行後10分以内のセッション |
| パスキーログイン | POST /api/v1/passkeys/login/options、finish | WebAuthnのユーザー検証 |
| ログアウト | POST /api/v1/session/logout | account専用セッションCookie |

認証確認APIは本人のUIDと表示名だけを返す。各連携サービスの操作権限はサービス側で判定する。登録済みの連携先へのログイン引き継ぎは、下記の共通入口を使用する。LMC本体とレンタル独自アカウントは別の認証経路を使用する。

## 有効化

1. 既存LMCと同じLINE LoginチャネルでLIFFアプリを追加する。Endpoint URL は `https://account.urakatabu.com/line.html`、スコープは `openid`。発行されたLIFF IDを `account-public/assets/config.js` に設定する。
2. Firebase Hostingの指示に従い、アカウント用サブドメインのDNSを接続する。
3. Secret Managerに `ACCOUNT_PASSKEY_TICKET_KEY` を設定し、`firebase deploy --only functions:accountApi --project urakata-app` を実行する。 `accountTickets` と `accountSessions` の `expiresAt` にFirestore TTLを設定する。
4. `firebase deploy --config firebase.account.json --only hosting --project urakata-app` でアカウントサイトだけを配置する。既存LMCを使うテスト利用者で本人確認・パスキー登録・再ログインと所要時間を確認する。

## アプリ共通の入口

各アプリは `https://account.urakatabu.com/` に `response_type=code`、`client_id`、`redirect_uri`、`state`、`code_challenge`、`code_challenge_method=S256` を付けて開く。連携先の表示名、完全一致の戻り先、利用条件は `functions/account-clients.js` にまとめる。ログイン画面とLINE本人確認画面はすべてのアプリで共用する。戻り先のアプリは従来のコード交換でPKCEとstateを検証する。

## アカウント確認の改善（2026-12-08）

連携パラメーターがある場合、最初にauthorizeを呼び、既存セッションと利用権限の確認後にアプリへ戻る。従来のsession・連携先照会・手動authorizeを既存セッションでは1回へ短縮。401の場合のみ登録済みの連携先名を照会し、パスキー・LINEのログイン方法を表示する。403と不正な連携パラメーターでは自動遷移しない。パスキー認証後も同じauthorizeで権限確認を行う。

確認中はログイン操作を隠し、ブランド表示と控えめな進行アニメーションを表示する。認証結果のブラウザキャッシュや、権限検証の省略は行わない。
