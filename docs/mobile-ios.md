# iOS / モバイル対応ガイド

Nib は Tauri v2 のデスクトップ・モバイル共通エントリポイント（`#[cfg_attr(mobile, tauri::mobile_entry_point)]`）を採用しており、macOS と iOS で同一の Rust コア・エディタ基盤を共有します。

## スマホ向け UX 最適化

画面幅 `768px` 以下（iPhone / コンパクト幅）では自動でモバイルレイアウトへ切り替わります。

- **Safe Area 対応**: `env(safe-area-inset-top)` / `env(safe-area-inset-bottom)` により Dynamic Island / ノッチ / ホームインジケータを避けて配置されます。
- **下バー（`src/mobile/BottomBar.tsx`）**: iPhone の Safari と同じ寸法です。左に「戻る」、中央にメニュー・タイトル・検索、右に「取り消す」（取り消したあとは「やり直す」も）。読み進めると指の動きに合わせてタイトルだけに縮みます。左右のスワイプで隣のタブへ移り、最後のタブの先は新しいタブになります。上へ引くか、タイトルをタップするとタブ一覧が開きます。
- **検索**: いちばん上に `New Note` があり、文字を入れると `Create “…”` になって、その名前のノートを作れます。
- **右上**: 同期と「コマンドを実行」。最近使ったコマンドが上に並びます。入力中は「完了」に変わります。
- **編集ツールバー（`src/mobile/EditorToolbar.tsx`）**: 入力中、キーボードの上に出ます。右端のボタンでキーボードを閉じます。このボタンは、プロパティなどほかの入力欄でも出ます。並べるボタンは設定 → `Phone` で変えられ、どのコマンドでも置けます。
- **タブ一覧（`src/mobile/TabOverview.tsx`）**: 開いているノートを、見ていたときの表示のままカードで並べます。カードの左スワイプで閉じ、`最近` で最近変更したノートを開けます。
- **左右のパネル（`src/mobile/Drawer.tsx`・`SideDrawers.tsx`）**: 画面のどこからでも横にスワイプすると開きます。`⋯` か、名前の長押しで、コンテナの追加・反対側への移動・取り外しができます。右パネルは設定 → `Phone` で切れます。
- **空のタブ（`src/components/StartPage.tsx`）**: 新規ノート・検索・クイックメモ・コマンドのボタンです。

配置は `config.toml` の `[mobile]` に入ります（[`configuration.md`](./configuration.md#スマホの画面)）。指で動かす部品は `src/mobile/spring.ts` のばねで動かし、途中で触っても続きから動きます。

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

下バーと右上のボタンが縮むのは、読んでいるときだけです。キーボードが出ている間に縮めると「完了」が消えて、キーボードを閉じられなくなります。

`src-tauri/src/ios_chrome.rs` は、iOS 26 以降がスクロール画面の端にかけるぼかしを切ります。切らないと、パネルの上端がにじみます。

## アニメーションの決まり

iOS の WebView では、JavaScript が 1 コマずつ動かすものは 60fps が上限です。システムの描画エンジンに渡した動きは画面の速さ（120Hz の iPhone なら 120Hz）で動き、ノートの読み込みなどで画面の処理が詰まっても止まりません。

- **動かすのは `transform` と `opacity` だけ**にします。幅・高さ・`bottom`・背景色を動かすと、毎コマ配置や塗り直しが起きます。
- 指に付いてくる動きは `createGlide`（`src/mobile/spring.ts`）を使います。離したあとのばねの動きを先に計算し、まとめて描画エンジンに渡します。配置が変わるものにだけ `createSpring` を使います（いまは使っていません）。
- 下バーの縮みは大きさを変えません。大きいバーが縮みながら消え、題名だけの小さいバー（`.nib-bar-mini`）が現れます。
- 一覧の並び替えや開閉は `rearrange`（`src/utils/rearrange.ts`）、ノートの行き来は `PageChange.tsx`、切り替えボタンは `Segments.tsx` に任せます。
- 大きな面を動かす前に、`will-change` を付けて 2 コマ待ちます。待たないと、塗っている間に動きの出だしが飛びます（タブ一覧の `zoom`）。
- 下バーを上に引いている間に、タブ一覧を先に描きます（`src/mobile/overviewPull.ts`）。ページの上には同じ見た目のカードが重なり、背景と他のカードは引いた分だけ現れます。離したときは待たずに、その場所からカードの位置へ縮みます。
- 離れるノートの写し（`captureNote`）は、エディタより先に取ります。`createLeavingNote` を画面より前に作るのはこのためです。
- 120Hz には `Info.ios.plist` の `CADisableMinimumFrameDurationOnPhone` が要ります。WebKit の非公開設定 `PreferPageRenderingUpdatesNear60FPSEnabled` は使いません。iOS 27.2 のシミュレーターでは、切ると 60fps が 30fps に落ちました。

## Info.plist と再インストール

- `src-tauri/Info.ios.plist` はビルド時に Info.plist へ合成されます。`UIApplicationSceneManifest` がないと、iOS は横向きにしても縦向きのセーフエリアを返し続けます。
- iOS は入れ直すたびにアプリの保存場所（コンテナの UUID）を変えます。起動時に `core/config.rs` の `repair_container_paths` が、`config.toml`・`state.json`・`trash.json` に残った古いパスを今の場所へ直します。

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
