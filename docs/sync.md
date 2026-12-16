# Vault & ハイブリッド Git 同期ガイド

Nib は個人用のノート管理を前提に、**PC（macOS）は Neovim / VS Code のように任意のフォルダをどこでも開ける自由さ**を維持しつつ、**iPhone（iOS）は Obsidian のように専用 Vault を選んで迷わず使える体験**を両立します。

## 状態と設定の分離（重要）

Vault のベースフォルダパス・同期モード・同期メタデータは `~/.config/nib/config.toml` には保存せず、**端末ローカルの状態ファイル**にのみ記録します。

- Vault 状態・同期設定: `~/.local/state/nib/state.json`（`vault` セクション）
- GitHub Personal Access Token: `~/.local/state/nib/credentials.json`（権限 `0600`）

## 4 つの Vault モード

1. **GitHub Sync（Plan A ハイブリッド方式）**
   - **macOS（デスクトップ）**: 通常のローカル `.git` リポジトリとして運用（ターミナルの `git` コマンドや他ツールと併用可能）。認証トークンは `.git/config` に書き込まず、実行時のみ一時ヘッダで渡します。
   - **iOS（モバイル）**: ローカルに `.git` フォルダを作らず、Rust (`reqwest`) だけで **GitHub Git Data API（Trees / Blobs / Commits / Refs）** と 3-way 差分同期します（`libgit2` 不要で軽量・高速）。
   - **安全なコンフリクト処理**: 同一ファイルを両端末で同時編集した場合、ローカル版を `<ファイル名> (conflict-iOS-YYYYMMDD-HHMM).md` として退避し、データを一切失わずに同期を完了します。
   - **削除の扱い**: 別の端末で削除したノートを開いたままでも、勝手に作り直しません。「このノートは削除されました」と表示して読み取り専用になり、`Restore` を押したときだけ元の場所に書き戻します。
   - **同期中の編集**: 同期中に書き換えたノートは上書きせず、次の同期で差分として扱います。保管庫のフォルダが空になっていた場合は「全部削除した」とみなさず、取り直します。
   - **ETag 最適化と大容量ガード**: iOS の GitHub API 同期では `If-None-Match`（ETag）と `last_sync_sha` 比較で未変更時は追加リクエストなしで終了します。また 5 MB 超のファイル同期時に警告し、50 MB 超は同期前にブロックして Cloudflare R2 への移行や `.gitignore` を案内します。
   - **Cloudflare R2 との併用**: バケット設定（キーを除く）を `.nib/config.toml` で保管庫と共有し、既存のローカル画像も設定画面の **R2へ移行** でまとめて R2 URL へ置き換えられます。
2. **Cloudflare R2（ダイレクト同期 ＋ 任意 GitHub Actions バックアップ）**
   - **R2 ダイレクト同期**: macOS / iOS ともに Rust の SigV4 クライアント（`ListObjectsV2` / `GET` / `PUT` / `DELETE`）を使って Cloudflare R2 バケット（デフォルトプレフィックス `vault/`）と直接 3-way 差分同期します。Account ID / Bucket / Access Key ID / Secret Key の 4 項目のみで開始でき、キーは `credentials.json`（`0600`）に安全に保存されます。
   - **任意の GitHub Actions 定期バックアップ**: R2 設定後に GitHub リポジトリと PAT を連携すると、`.github/workflows/nib-r2-backup.yml` を自動作成し、指定した **頻度（Daily / Weekly / Monthly）** と **実行時刻** に R2 から GitHub へ自動コミットして過去履歴を保全します。
   - **初期化時の注意**: GitHub バックアップを新規連携（初期化）すると、**現在 R2 にある既存データはすべて削除され、連携先 GitHub リポジトリの内容で R2 が初期化されます**（空のリポジトリなら R2 も空になります）。連携前に既存データを退避してください。
   - **必要な PAT 権限**: ワークフロー作成のため `Contents: Write` と `Workflows: Write` 権限が必要です（Actions Secrets `NIB_R2_*` を自動暗号化登録する場合は `Secrets: Write` も付与、未付与時はリポジトリ設定で手動登録できます）。
3. **iCloud Drive**
   - macOS では `~/Library/Mobile Documents/com~apple~CloudDocs/Nib` を専用フォルダとして作成・利用できます。
   - iOS では iCloud Capability を付与した署名ビルドで利用可能です（※個人無料アカウントの 7 日サイドロードでは Apple 制限により iCloud Entitlement を付与できないため、GitHub Sync・Cloudflare R2・Local の利用を推奨します）。
4. **Local Folder（この端末のみ）**
   - リモート同期なしで端末内フォルダ（macOS: `~/Documents/Nib` / iOS: ファイルアプリ「この iPhone 内 > Nib」）を利用します。

## 同期タイミング・コマンド・設定

- **初回起動時 / フォーカス復帰時**: 自動同期（デフォルト ON）
- **定期自動同期**: アプリを開いている間 **5 分ごと** に自動同期（設定 → `Vault & Sync` で変更可能、`0` で手動のみ）
- **手動同期**: `Cmd+Shift+G`（`Git: Sync Now`）、ステータスバーの同期バッジ、または iOS 右上ガラスバーの同期ボタン
- **セットアップ呼び出し**: コマンドパレットから `Vault: Setup / Sync`（iOS は初回起動時に自動でオンボーディング表示）
- **コミットメッセージ**: 設定 → `Vault & Sync` の `Commit message` で自由に変更可能（デフォルト: `sync: {{date}} ({{device}})`）

## Git コンテナ

GitHub Sync のときだけ、`Git` コンテナが使えます。Mac では `Show Git`（コマンドパレット）か `+` から、iPhone では右パネルにあります。

- **変更**: 前回のコミットから変わったファイル。選ぶと差分が出ます。メッセージを書いて `Commit & Sync` を押すと、すべてをコミットして同期します。空なら設定のメッセージを使います。矢印のボタンで 1 ファイルずつ元に戻せます。
- **履歴**: コミットと、その中のファイルの差分。`This note` で開いているノートの履歴だけにします。差分の画面から、その版に戻せます。白抜きの点は、まだ GitHub にないコミットです。
- **ブランチ**: 名前を押すと一覧が出て、切り替えと作成ができます。切り替える前に、今の変更をコミットします。
- 中央のパネルに置くと、一覧と差分が横に並びます。

PC は本物の `git`（`src-tauri/src/core/repo/local.rs`）、iPhone は GitHub の API（`repo/github.rs`）に聞き、同じ形の答えを返します。iPhone にはリポジトリがないので、「前回のコミット」は最後に同期した内容です。そのため、履歴と差分を見るには通信が必要です。

iPhone でのブランチ切り替えは、今のブランチを同期しきってから、切り替え先との 3-way 差分を取ります。途中で通信が切れても元のブランチには戻しません。戻すと、届いた分が「元のブランチへの編集」に見えてしまうためです。次の同期で続きから終わります。

## GitHub 以外の同期先

Obsidian Sync のように自前のサーバーで同期し、Web や AI（MCP）からも使えるようにする計画は [`server.md`](./server.md) にあります。

## 一般リリース時の規約・設計方針

GitHub 同期を一般公開（OSS / macOS 直配布 / App Store）する際の利用規約・AUP・商標・API 負荷対策・Keychain 移行などの整理とチェックリストは [`release-policy.md`](./release-policy.md) を参照してください。
