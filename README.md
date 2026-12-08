# lmc-app
## フロントエンドの公開

`app.urakatabu.com` は複数アプリ共用です。LMCだけのファイルでHostingをデプロイすると、他のアプリが削除されます。

公開には [ポータルのリポジトリ](https://github.com/erdaosataillang/festival-radios) の最新mainを使い、そこで `node scripts/prepare-pages.mjs` → `firebase deploy --only hosting:portal --project urakata-app --non-interactive` を実行します。LMCの最新mainと全アプリをまとめて構築し、公開済みアプリの欠落を検査します。検査を省略しないでください。このリポジトリからはFunctions・Firestoreの明示した対象だけを公開します。

### データ閲覧の追加本人確認（2026-12-08）

共通アカウントの `file-database` クライアントは `file.urakatabu.com` と既存確認用ドメインの固定コールバックだけを許可。usersの明示的なadmin権限、停止・無効化・fileAccess=falseの拒否、2分以内のパスキー認証を検証して、`fileDatabaseAuthorizationCodes` に認証方式・時刻・PKCE・1分の期限を記録する。既存クライアントの認証コード形式は変更しない。フロントはこの用途で既存セッションを自動採用せず、必ずパスキー操作を表示する。閲覧許可自体はファイルサーバー側が開始時刻・UID・元のファイルセッションを照合して発行する。
