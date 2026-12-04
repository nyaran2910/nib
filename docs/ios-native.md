# iOS の SwiftUI 化と拡張機能の両立

スマホの UI を SwiftUI にしつつ、拡張機能を残せるかの検討結果です（2026-12-04）。**両立できます。** 実際の Nib の本体に SwiftUI の下バーと拡張機能パネルを載せた試作で確認しました。

## 結論

エディタだけを Web のまま残し、周りの UI を SwiftUI に置き換えます。拡張機能は「画面を直接描く」のではなく「何を表示するかを JavaScript で宣言する」形にし、iOS では SwiftUI が、Mac では Web が描きます。

```text
+-------------------------------------------+
|  SwiftUI: 下バー・タブ一覧・サイドバー・設定  |
|  拡張機能のパネル（宣言を SwiftUI で描画）    |
+-------------------+-----------------------+
| WKWebView         | JavaScriptCore        |
| CodeMirror エディタ | 拡張機能の JavaScript   |
+-------------------+-----------------------+
|  Rust コア（ファイル・検索・同期。Mac と共通） |
+-------------------------------------------+
```

全部を SwiftUI で書き直す案は勧めません。Markdown の装飾・数式・Vim・エディタ拡張は CodeMirror の上に作ってあり、`TextKit` で作り直すと Mac と別の製品になって、エディタを拡張する拡張機能も動かなくなります。

## 試作で確かめたこと

`docs/prototypes/ios-native-shell/` の約 200 行で、iOS 27 シミュレータ上の本物の Nib に対して次が動きました。

- `WKWebView` の上に `UIHostingController` で SwiftUI を重ね、`glassEffect` の下バーと標準の `Menu` を表示する。
- 下バーから既存のコマンドを実行する。`window.nib.api.commands.execute(...)` をそのまま使え、Web 側の変更は不要だった。
- `JavaScriptCore` で拡張機能を動かし、`nib.register({ title, view(note) })` が返した宣言（リスト・行・アイコン・タップ）を SwiftUI の `List` として表示する。行をタップするとエディタが該当行へ移動する。
- 権限の追加は不要。無料 Apple ID の 7 日署名で配れる。

動かし方: `pnpm tauri ios build --target aarch64-sim` のあと、`src-tauri/gen/apple/Externals/arm64/` の `libapp.a` を試作フォルダの `lib/` にコピーし、Swift ファイルと `main.mm` を `Sources/` に置いて `xcodegen generate` でプロジェクトを作ります。

## 拡張機能の作り方はどう変わるか

| 拡張機能の種類 | iOS での動き |
| --- | --- |
| コマンド・キーバインド・設定項目・イベント | そのまま動く。設定画面は宣言から SwiftUI が描く |
| エディタ拡張（CodeMirror） | そのまま動く。エディタは Web のまま |
| コンテナの `view()`（宣言） | SwiftUI のネイティブ部品で表示される |
| コンテナの `mount(el)`（DOM を直接描く） | その画面だけ `WKWebView` で表示される（見た目は Web） |

`mount` は今の API なので、既存の書き方も捨てずに済みます。コンテナの設定とアクションはすでに宣言式なので（[`plugins.md`](./plugins.md)）、足すのは `view()` だけです。

## 進める順番

1. **下バーとメニュー**: 試作を整えて置き換える。いちばん見た目の差が出て、失敗しても Web 版に戻せる。
2. **タブ一覧とサイドバー**: ファイル一覧は Rust から直接受け取る。
3. **設定・初回セットアップ・検索**。
4. **拡張機能の `view()`** を Mac と iOS の両方に追加する。

## 注意点

- 画面の部品が Mac（Solid）と iOS（SwiftUI）の 2 つになり、UI の変更は両方に要る。共通なのは Rust コア・エディタ・コマンド・拡張機能の API。
- キーボードの高さやスクロール位置など、Web とネイティブの間で受け渡す状態が増える。今ある `nib:keyboard` と同じ仕組みで足りる。
- App Store で配る場合、拡張機能をアプリ内で配布すると審査ガイドライン 2.5.2 / 4.7 の対象になる。自分で署名して入れる分には関係ない。
- `glassEffect` は iOS 26 以降。それより古い iOS では標準のぼかしに置き換える。
