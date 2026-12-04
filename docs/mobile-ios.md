# iOS / モバイル対応ガイド

Nib は Tauri v2 のデスクトップ・モバイル共通エントリポイント（`#[cfg_attr(mobile, tauri::mobile_entry_point)]`）を採用しており、macOS と iOS で同一の Rust コア・エディタ基盤を共有します。

## スマホ向け UX 最適化

画面幅 `768px` 以下（iPhone / コンパクト幅）では自動でモバイルレイアウトへ切り替わります。

- **Safe Area 対応**: `env(safe-area-inset-top)` / `env(safe-area-inset-bottom)` により Dynamic Island / ノッチ / ホームインジケータを避けて配置されます。
- **下バー（`src/mobile/BottomBar.tsx`）**: iPhone の Safari と同じ構成・寸法です。左に「戻る」、中央にメニューとタイトルと新規ノート、右にタブ。下へ読み進めるとタイトルだけに縮みます。左右のスワイプで隣のタブへ、上へ引くとタブ一覧が開きます。タイトルのタップで検索します。
- **タブ一覧（`src/mobile/TabOverview.tsx`）**: 開いているノートを、見ていたときの表示のままカードで並べます。カードの左スワイプで閉じ、`最近` で最近変更したノートを開けます。
- **サイドバー（`src/mobile/Drawer.tsx`）**: エディタ以外のコンテナ（Explorer・Properties・プラグイン）を切り替えて表示します。

SwiftUI への移行の検討は [`ios-native.md`](./ios-native.md) を参照してください。

## キーボードと余白の仕組み

iOS 標準の挙動に任せると、レイアウトはキーボードのアニメーション後に遅れて動き、標準の「∧ ∨ ✓」バーが約 60pt を占有します。Nib では次のようにしています。

- `tauri.conf.json` の `disableInputAccessoryView` で標準バーを非表示にします。
- `src-tauri/src/ios_keyboard.rs` が WKWebView 自身のキーボード追従を止め、キーボードが動き始めた瞬間に最終的な高さと時間を `nib:keyboard` イベントで渡します。
- `src/utils/keyboard.ts` がそれを CSS 変数 `--nib-kb` / `--nib-kb-ms` と `body.nib-keyboard-open` に反映し、フォーカス中の入力欄やカーソルをキーボードの上に保ちます。

CSS を書くときの決まり:

- `env(safe-area-inset-*)` を直接使わず、`tokens.css` の `--nib-safe-*` を使います。
- 画面下端に接する要素は `--nib-bottom-inset`（セーフエリアとキーボードの大きい方）を使います。両者を足すと空白ができます。
- シートの出入りは `translate`、ドラッグ追従は `transform` で動かします。閉じるアニメーションは `src/utils/presence.ts` の `createPresence` が担当します。

## Info.plist と再インストール

- `src-tauri/Info.ios.plist` はビルド時に Info.plist へ合成されます。`UIApplicationSceneManifest` がないと、iOS は横向きにしても縦向きのセーフエリアを返し続けます。
- iOS は入れ直すたびにアプリの保存場所（コンテナの UUID）を変えます。起動時に `core/config.rs` の `repair_container_paths` が、`config.toml`・`state.json`・`sessions.json`・`trash.json` に残った古いパスを今の場所へ直します。

## iOS での同期方針

- macOS 側は任意のディレクトリや単体 `.md` ファイルを何枚でも独立ウィンドウで開けます。
- iOS 側は iCloud Drive の専用フォルダをホームとして開く運用を前提としており、端末ローカル状態（`state.json`）や R2 API キー（`credentials.json`）は絶対に同期フォルダへ混ぜないため、端末間の設定競合が発生しません。

## アプリアイコン方針（Light / Dark / Tinted 自動切替）

iOS 18 以降の Appearances（Single Size `1024x1024` / `universal` / `ios`）を用いて、ホーム画面の外観モードに応じて自動で切り替えます。

- **ライトモード（デフォルト / Any Appearance）**: `AppIcon-Light.png` — 白背景 (`#FFFFFF`) ＋ 黒ペン (`#0C0C0C`)
- **ダークモード (`luminosity: dark`)**: `AppIcon-Dark.png` — 黒背景 (`#0C0C0C`) ＋ 白ペン (`#FFFFFF`)
- **ティンテッド (`luminosity: tinted`)**: `AppIcon-Tinted.png` — 黒背景 (`#000000`) ＋ 白ペン (`#FFFFFF`)

マスターアセットは Git 管理下の `src-tauri/icons/ios/AppIcon.appiconset/` に保管しています。`pnpm tauri ios init` を再実行した直後は生成先へ上書きコピーしてください。

## iOS ビルド初期化手順（Xcode + Rust 導入後）

```bash
# Rust iOS ターゲットを追加
rustup target add aarch64-apple-ios aarch64-apple-ios-sim

# Tauri v2 iOS プロジェクト生成
pnpm tauri ios init

# Light / Dark / Tinted 対応の Nib アイコンを反映
rm -rf src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset
cp -R src-tauri/icons/ios/AppIcon.appiconset src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset

# iOS シミュレータ / 実機で起動
pnpm tauri ios dev
```
