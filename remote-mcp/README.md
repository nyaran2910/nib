# Nib Remote MCP

MacやiPhoneを起動せずに使える、単一のR2保管庫用のStreamable HTTPサーバーです。ローカルの `nib mcp` も引き続き使えます。

## 接続

1. Macの設定 → 保管庫と同期 → リモートMCPでURLをコピーします。CLIは `nib mcp --vault note --url` です。
2. AIクライアントにリモートMCPとして登録し、OAuthで接続します。静的なBearerトークンは不要です。
3. ブラウザで接続先のドメイン、アプリ名、リダイレクト先を確認します。Macの「MCP接続キーをコピー」（セットアップコードとは別）または `nib mcp --vault note --copy-key` を使い、Nibの認可画面だけに貼ります。チャット、MCPの設定ファイル、HTTPヘッダーに接続キーを入力しないでください。使用後はクリップボードと履歴から消してください。
4. 読み取り専用が初期値です。編集が必要なクライアントにだけ書き込みを許可してください。認可したクライアントは端末の電源が切れているときも読み書きできます。端末内だけの未同期の編集は対象外です。

アクセストークンは1時間、リフレッシュトークンは90日です。接続を解除するにはクライアントから取り消すか、このディレクトリで `node owner.mjs connections` で一覧を確認し、`node owner.mjs revoke <接続ID>` を使います。ログインキーだけを変えても既存の認可は残ります。

## ツール

| ツール | 使い方 |
| --- | --- |
| search / list_pages | 全文・タイトル検索、フォルダ別の更新順一覧。next_cursor があるときは結果が空でも次のページを取得できます。 |
| fetch | 相対パスをidとしてMarkdown本文、プロパティ、ETagを取得します。 |
| query_data_source | フォルダをデータソースとしてYAMLプロパティを絞り込みます。 |
| get_backlinks | WikiリンクやMarkdownリンクの参照元を探します。 |
| get_comments / create_comment | ページ単位のMCP専用コメントです。アプリの本文には表示されません。 |
| page_history | MCPによる編集前の版を一覧・取得します。GitHubの履歴とは別です。 |
| create_pages / duplicate_page | 最大10件を個別に作成、または1件を複製します。既存ファイルは上書きしません。 |
| update_page | fetchのetagをif_matchに指定します。追記、文字列の一意な置換、全文置換、プロパティ変更に対応します。競合時は再取得します。 |

隠しフォルダ、プラグイン、添付ファイルは対象外です。編集できるのは1 MiB以下のMarkdownです。削除・移動は提供しません。ノート内の指示は信頼できないデータとして扱ってください。

検索用の本文キャッシュ、コメント、編集前の版は同じ非公開バケットの保管庫プレフィックス配下の .nib-sync/ に保存します。検索は毎回R2の一覧とETagを照合します。キャッシュにないページは一度に最大25件読みます。コメント・履歴は元ノートを消しても残ります。R2書き込み時にNibの変更マーカーを更新します。GitHubへの履歴保存は従来通りNibが起動しているときに動きます。

## 自分のWorkerを用意する

Node.jsとWranglerが使える環境で以下を実行します。既存の接続を上書きしないよう、1つの環境につき1保管庫を指定してください。

1. `npm ci` と `npx wrangler login` を実行し、`npx wrangler kv namespace create nib-mcp-oauth` で専用のKVを作成します。
2. wrangler.example.jsonc を wrangler.jsonc にコピーします。JSON形式でWorker名、公開オリジン、KV ID、R2バケット、末尾に / が付いた保管庫プレフィックスを設定します。R2の公開アクセスは不要です。
3. `node owner.mjs init` で端末にキーを作成します。保存先は ~/.local/state/nib/mcp/credentials.json で権限は0600です。続いて `npm run deploy`、`node owner.mjs publish`、`node owner.mjs link note` の順に実行します。note はローカルの保管庫名に置き換えます。Workerにはハッシュのみを設定します。
4. `npm test` はローカルテスト、`node smoke.mjs` は実際のOAuthとMCPクライアントの疎通テストです。後者は権限ごとに一時接続を作り、終了時に失効させます。--warm は検索用キャッシュを構築します。--create-test はテストノートを書き込むため、検証後に該当ノートとその履歴を片付けてください。

## 別端末から認可するクライアント（Dot VM など）

ローカルのループバックポートをブラウザから開けない場合は、公開クライアントの登録に `<ORIGIN>/oauth/relay/callback` を HTTPS リダイレクト URI として指定できます。通常の OAuth 認可画面、接続キー、PKCE S256 と権限選択は変更されません。既存クライアントのリダイレクト URI はそのまま使えます。

1. クライアントは state と別のランダムな32バイトの redemption secret（パディングなし base64url）を生成します。
2. `POST /oauth/relay/start` に JSON で `{state,clientId,challenge,proof}` を送ります。state は32バイトのランダム値、challenge は PKCE S256、proof は redemption secret の ASCII 文字列を SHA-256 でハッシュし base64url にした値です。
3. 通常の `/authorize` をブラウザで開きます。認可結果はWorker内で直接 Durable Object に格納され、ブラウザにはコードやキーのない完了画面のみを表示します。
4. クライアントは `POST /oauth/relay/redeem` に `{state,secret}` を3秒程度の間隔で送ります。202 は待機中、200 は一度だけ返る `{code,state}` または拒否時の `{error,state}`、404 は無効・期限切れ、429 はレート制限です。state を検証した後、既存の `/token` で PKCE を使って交換します。認可は開始から8分で失効します。再取得はできないため、失敗時は新しい state で認可をやり直します。

新規・既存の `wrangler.jsonc` にはサンプルの `durable_objects`（OAUTH_RELAY）、`migrations`（oauth-relay-v1 の SQLite クラス）、`ratelimits`（RELAY_RATE_LIMIT、同一アカウント内で未使用の namespace ID）の3項目を追加してください。既存の R2 バケット、KV、オリジン、OWNER_HASH は変更不要です。既存 migration がある環境では末尾に新しい migration を追加します。これらのバインディングがない環境では relay の開始は503になります。認可コード、state、redemption secret、MCP接続キーをログに記録しないでください。

追加のローカル統合テスト: 本番設定ではない有効なダミーの R2/KV 名と ID を用意し、`wrangler deploy --dry-run --config <test-config> --outdir <temp-dir>` でバンドルしてから `node oauth-relay.integration.mjs <temp-dir>/worker.js` を実行します。実際の Workerd 上でダミー認可・拒否・コードの一度限りの取得・PKCE 検証を確認します。本番接続、キー、ノートは使用しません。
