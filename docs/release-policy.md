# 一般リリース方針・外部エコシステム（GitHub 同期）規約チェックリスト

Nib を個人利用から一般公開（OSS 配布 / macOS 直配布 / App Store リリース）へ移行するにあたっての、**GitHub 利用規約・商標ポリシー・Apple 審査ガイドライン**に関する整理と実装方針です。

> 本ドキュメントは技術設計・リリース準備のための整理であり、商用公開時の最終判断は最新の GitHub Terms of Service / Acceptable Use Policies・Apple App Store Review Guidelines、および必要に応じて法務確認を前提とします。

---

## 1. GitHub 同期の基本的な位置づけ（規約観点）

ユーザー自身の GitHub アカウントとリポジトリに対し、公式の Git プロトコルおよび GitHub REST API（Git Data API）を用いて Markdown ノートを同期する仕組み自体は、**GitHub の利用規約違反ではありません**。

- **維持すべき前提（BYO: Bring Your Own Account）**
  - アプリ提供者側の共通トークンは一切使用せず、ユーザー各自の認証情報・各自のリポジトリを使用する（ToS Section H のトークン共有によるレート制限回避を絶対にしない）。
  - 公式 API / 標準 Git プロトコルのみを利用する（スクレイピングや非公開エンドポイントを使用しない）。
  - Markdown テキスト管理を主用途とし、汎用クラウドストレージ・CDN の代替として宣伝・誘導しない。

---

## 2. リリース前に対応すべき方針・タスク

### A. デフォルト同期先の見直しと UI 表記
- **デフォルトモードの変更**: 初回セットアップ（`VaultSetupModal`）の初期選択は **`Local`（正規署名ビルドでは `iCloud Drive`）** とし、GitHub 同期は「開発者向け／任意で接続できる外部 Git 連携（BYO Repo）」として位置づける。
- **商標・提携誤認の防止（GitHub Trademark / Logo Policy）**:
  - GitHub 公式ロゴ（Octocat 等）はアプリや機能のブランドアイコンとして使用しない（現行の汎用アイコンを維持）。
  - UI やストア説明文では GitHub 公式提携と誤認されない表記（例: `Sync with GitHub` / 非公式の外部リポジトリ連携である旨の明記）にする。
- **エコシステム依存の軽減（将来対応）**:
  - 任意のリモート URL（GitLab / Gitea / 自前 Git サーバー等）も選べる汎用 Git 連携へ拡張できる余地を残す。

### B. API 負荷・ストレージ肥大化対策（GitHub AUP / Section H 対策）
- **過剰な自動ポーリングの抑制**:
  - 現行のデフォルト定期同期間隔（`5 分`）を見直し、一般公開時は長め（例: `15〜30 分`）または「起動時・手動・保存後デバウンス」中心にする。
  - iOS の GitHub Git Data API 同期（`sync_github_api_vault`）に **`If-None-Match`（ETag）** および **`last_sync_sha` との事前比較** を導入し、リモート未変更時は `304 Not Modified`（レート枠消費なし）または最小リクエスト（1 回）で終了させる。
- **バイナリ肥大化の防止**:
  - 大容量ファイル（画像・PDF・動画など）の Git 同期によるリポジトリ肥大化（GitHub 推奨上限 1〜5GB / 単一ファイル 100MB）を防ぐため、サイズ上限チェック・警告や、画像は Cloudflare R2 / `.gitignore` へ逃がす導線を用意する。

### C. 認証・セキュリティ（GitHub 推奨 & Apple 審査対策）
- **トークンの Keychain 移行**:
  - 現行の `~/.local/state/nib/credentials.json`（平文 JSON / `0600`）から、iOS / macOS ともに **OS Keychain** 保存へ移行する。
- **認証フローの改善**:
  - Personal Access Token（PAT）の手動コピペだけでなく、一般公開向けには **GitHub OAuth App / GitHub App** 認証フローの導入を検討する（GitHub 推奨であり、App Store 審査時の UX・動作確認の摩擦も減らせる）。
  - PAT 入力を残す場合も、必要最小限のスコープ（Fine-grained PAT で対象リポジトリの `Contents: Read and write` のみ）を UI 上で案内する。

### D. 配布チャネル別の注意点（macOS / iOS）
- **iOS App Store**:
  - **プライバシーポリシー（Guideline 5.1.1）**: ユーザーが GitHub 同期を有効にした場合、ノートデータがユーザー指定の GitHub リポジトリへ送信・保存される旨を明記する。
  - **審査用アカウント / 手順（Guideline 2.1）**: 審査員が外部同期機能を検証できるよう、App Store Connect の審査メモにテスト手順や検証用リポジトリ／アカウント情報を記載する。
  - **エラーハンドリング**: トークン失効・権限不足・オフライン時にクラッシュせず分かりやすく案内する。
- **macOS 配布形態**:
  - **直配布（DMG / Homebrew + Apple Notarization）**: 現行の外部 `git` CLI 呼び出し方式がそのまま利用可能。
  - **Mac App Store（App Sandbox 必須）**: サンドボックス内では外部 `git` バイナリの実行が制限されるため、Mac App Store へ出す場合は Pure-Rust / `git2` / API ベースへ切り替える必要がある。

---

## 3. リリース前チェックリスト

- [ ] 初回セットアップのデフォルト選択を `Local` / `iCloud Drive` に変更（GitHub はオプション連携へ）
- [ ] UI・README・ストア説明で GitHub との非公式連携であることを明記（公式ロゴ不使用を維持）
- [ ] iOS GitHub API 同期に ETag（`If-None-Match`）と `last_sync_sha` 早期リターンを実装
- [ ] 自動同期のデフォルト間隔を見直し（例: 15〜30 分、または変更ベース同期）
- [ ] 大容量ファイルの同期ガード（上限警告 / `.gitignore` 案内 / R2 推奨）を実装
- [ ] PAT / トークンの保存先を `credentials.json` から OS Keychain へ移行
- [ ] （推奨）GitHub OAuth / GitHub App 認証に対応
- [ ] プライバシーポリシー作成（GitHub / Cloudflare R2 へのデータ送信を明記）
- [ ] macOS の配布方式を決定（直配布＋公証 or Mac App Store 用に外部 `git` 依存を排除）
