# Nib Documentation

Nib は、**macOS / iOS 向けの超軽量・高速なローカルファースト Markdown ノートアプリ**です。

## 目次

1. [アーキテクチャ概要 (`architecture.md`)](./architecture.md)
   - Tauri v2 集中管理型 Rust コア、マルチウィンドウ設計、CodeMirror 6 & Vim 実装
2. [設定・コマンド・キーバインド (`configuration.md`)](./configuration.md)
   - 3 層設定管理、コマンドパレット (`Cmd+P`)、キーバインドのカスタマイズ
3. [4 種類の fzf ファジー検索とタグ管理 (`search.md`)](./search.md)
   - Omni Search / ファイル名検索 / 本文検索 / タグ検索の使い方と仕組み
4. [画像管理・WebP 自動変換・Cloudflare R2 (`images-and-r2.md`)](./images-and-r2.md)
   - WebP 自動変換 ON/OFF、R2 API キー設定、オフラインキャッシュ、参照カウントとゴミ箱
5. [iOS / モバイル対応 (`mobile-ios.md`)](./mobile-ios.md)
   - スマホ向け UI（下バー・左右のパネル・編集ツールバー）、iCloud 同期、Tauri v2 iOS ビルド手順
6. [Vault & ハイブリッド Git 同期 (`sync.md`)](./sync.md)
   - Plan A ハイブリッド同期（macOS `.git` ＋ iOS GitHub API）、Git コンテナ（差分・履歴・ブランチ）、初回セットアップ
7. [セッション管理 (`sessions.md`)](./sessions.md)
   - tmux 風セッションサーバー、自動リングバッファ、名前付き永続セッション
8. [プラグイン (`plugins.md`)](./plugins.md)
   - `.nib/plugins/` に置く隔離されたプラグイン（実験中）と、開発用の `window.nib`
9. [一般リリース方針・外部エコシステム規約チェックリスト (`release-policy.md`)](./release-policy.md)
   - GitHub 同期の規約（ToS / AUP / 商標）、API 負荷対策、Keychain・App Store 審査・配布方針
10. [iOS の SwiftUI 化と拡張機能の両立 (`ios-native.md`)](./ios-native.md)
    - 検討結果、試作で確かめたこと、進める順番
11. [自前の同期サーバー（Nib Server）の方針 (`server.md`)](./server.md)
    - GitHub 以外の同期、Web 版、MCP。置き場所・料金・展開のしかた（まだ作っていない）
