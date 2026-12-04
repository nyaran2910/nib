# Vault & ハイブリッド Git 同期ガイド

Nib は個人用のノート管理を前提に、**PC（macOS）は Neovim / VS Code のように任意のフォルダをどこでも開ける自由さ**を維持しつつ、**iPhone（iOS）は Obsidian のように専用 Vault を選んで迷わず使える体験**を両立します。

## 状態と設定の分離（重要）

Vault のベースフォルダパス・同期モード・同期メタデータは `~/.config/nib/config.toml` には保存せず、**端末ローカルの状態ファイル**にのみ記録します。

- Vault 状態・同期設定: `~/.local/state/nib/state.json`（`vault` セクション）
- GitHub Personal Access Token: `~/.local/state/nib/credentials.json`（権限 `0600`）

## 3 つの Vault モード

1. **GitHub Sync（Plan A ハイブリッド方式）**
   - **macOS（デスクトップ）**: 通常のローカル `.git` リポジトリとして運用（ターミナルの `git` コマンドや他ツールと併用可能）。認証トークンは `.git/config` に書き込まず、実行時のみ一時ヘッダで渡します。
   - **iOS（モバイル）**: ローカルに `.git` フォルダを作らず、Rust (`reqwest`) だけで **GitHub Git Data API（Trees / Blobs / Commits / Refs）** と 3-way 差分同期します（`libgit2` 不要で軽量・高速）。
   - **安全なコンフリクト処理**: 同一ファイルを両端末で同時編集した場合、ローカル版を `<ファイル名> (conflict-iOS-YYYYMMDD-HHMM).md` として退避し、データを一切失わずに同期を完了します。
   - **削除の扱い**: 別の端末で削除したノートを開いたままでも、勝手に作り直しません。「このノートは削除されました」と表示して読み取り専用になり、`Restore` を押したときだけ元の場所に書き戻します。
   - **同期中の編集**: 同期中に書き換えたノートは上書きせず、次の同期で差分として扱います。保管庫のフォルダが空になっていた場合は「全部削除した」とみなさず、取り直します。
2. **iCloud Drive**
   - macOS では `~/Library/Mobile Documents/com~apple~CloudDocs/Nib` を専用フォルダとして作成・利用できます。
   - iOS では iCloud Capability を付与した署名ビルドで利用可能です（※個人無料アカウントの 7 日サイドロードでは Apple 制限により iCloud Entitlement を付与できないため、GitHub Sync または Local の利用を推奨します）。
3. **Local Folder（この端末のみ）**
   - リモート同期なしで端末内フォルダ（macOS: `~/Documents/Nib` / iOS: ファイルアプリ「この iPhone 内 > Nib」）を利用します。

## 同期タイミング・コマンド・設定

- **初回起動時 / フォーカス復帰時**: 自動同期（デフォルト ON）
- **定期自動同期**: アプリを開いている間 **5 分ごと** に自動同期（設定 → `Vault & Sync` で変更可能、`0` で手動のみ）
- **手動同期**: `Cmd+Shift+G`（`Git: Sync Now`）、ステータスバーの同期バッジ、または iOS 右上ガラスバーの同期ボタン
- **セットアップ呼び出し**: コマンドパレットから `Vault: Setup / Sync`（iOS は初回起動時に自動でオンボーディング表示）
- **コミットメッセージ**: 設定 → `Vault & Sync` の `Commit message` で自由に変更可能（デフォルト: `sync: {{date}} ({{device}})`）

## 一般リリース時の規約・設計方針

GitHub 同期を一般公開（OSS / macOS 直配布 / App Store）する際の利用規約・AUP・商標・API 負荷対策・Keychain 移行などの整理とチェックリストは [`release-policy.md`](./release-policy.md) を参照してください。
