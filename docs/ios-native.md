# iOS の SwiftUI 化と拡張機能の両立

スマホの UI を SwiftUI にしつつ、拡張機能を残せるかの検討結果です（2026-12-04）。**両立できます。** 実際の Nib の本体に SwiftUI の下バーと拡張機能パネルを載せた試作で確認しました。

## 結論

エディタだけを Web のまま残し、周りの UI を SwiftUI に置き換えます。拡張機能は「画面を直接描く」のではなく「何を表示するかを JavaScript で宣言する」形にし、iOS では SwiftUI が、Mac では Web が描きます。

```text
+-------------------------------------------+
|  SwiftUI: 下バー・タブ一覧・サイドバー・設定  |
|  拡張機能のパネル（宣言を SwiftUI で描画）    |
+-------------------+-----------------------+
| WKWebView         | 隔離した WebView       |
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
- 拡張機能の JavaScript を別に動かし（試作では `JavaScriptCore`）、`nib.register({ title, view(note) })` が返した宣言（リスト・行・アイコン・タップ）を SwiftUI の `List` として表示する。行をタップするとエディタが該当行へ移動する。
- 権限の追加は不要。無料 Apple ID の 7 日署名で配れる。

動かし方: `pnpm tauri ios build --target aarch64-sim` のあと、`src-tauri/gen/apple/Externals/arm64/` の `libapp.a` を試作フォルダの `lib/` にコピーし、Swift ファイルと `main.mm` を `Sources/` に置いて `xcodegen generate` でプロジェクトを作ります。

## 拡張機能の作り方はどう変わるか

| 拡張機能の種類 | iOS での動き |
| --- | --- |
| コマンド・キーバインド・設定項目・イベント | そのまま動く。設定画面は宣言から SwiftUI が描く |
| エディタ拡張（CodeMirror） | そのまま動く。エディタは Web のまま |
| コンテナの `view()`（宣言） | SwiftUI のネイティブ部品で表示される |
| コンテナの `mount(el)`（DOM を直接描く） | その画面だけ `WKWebView` で表示される（見た目は Web） |

`view()` と `mount()` は、どちらも正式な書き方として Mac と iPhone で動いています（[`plugins.md`](./plugins.md)）。SwiftUI に移すときは、`view()` の描き手を足すだけで済みます。

決めたこと:

- **拡張機能は JavaScript、Swift は Nib 本体だけ。** Swift のコードは iOS ではあとから読み込めず、Mac でも動きません。
- **実行は隔離した WebView で行う。** `JavaScriptCore` だけだと、通信・Worker・IndexedDB・Canvas がなく、動かせない拡張機能が多くなります。
- **テーマは CSS ではなく値（色・余白・フォント）で作る。** CSS は SwiftUI の部品に届きません。
- Obsidian の人気上位 60 個のうち、スマホで動くのは 55 個でした（2026-12 調べ）。この作りで原理的に無理なものはありません。画面を自由に描くもの（Excalidraw など）は `mount()`、本文の動作を変えるものはエディタ拡張、Obsidian の内部を書き換えるものは専用の API が要ります。

## 進める順番

拡張機能の API を先に固めます。先に SwiftUI を作ると、あとで API が変わるたびに両方を直すことになるためです。

1. ~~`.nib/plugins/` からの読み込み・許可・隔離、ノートの検索、`view()` と `mount()`~~（済み）
2. ~~本文のコードブロックへの埋め込み~~（済み）
3. ~~Dataview 風・カレンダーなどを公開 API だけで作り、足りないものを足す~~（済み。[`plugins.md`](./plugins.md#付属のプラグイン)）。しばらく使って、足りないものをさらに足す。
4. API を固定する。
5. SwiftUI に置き換える。下バーとメニュー → タブ一覧とパネル → 設定・検索の順。`view()` の部品も SwiftUI で描く。

## 注意点

- 画面の部品が Mac（Solid）と iOS（SwiftUI）の 2 つになり、UI の変更は両方に要る。共通なのは Rust コア・エディタ・コマンド・拡張機能の API。
- キーボードの高さやスクロール位置など、Web とネイティブの間で受け渡す状態が増える。今ある `nib:keyboard` と同じ仕組みで足りる。
- App Store で配る場合、拡張機能をアプリ内で配布すると審査ガイドライン 2.5.2 / 4.7 の対象になる。自分で署名して入れる分には関係ない。
- `glassEffect` は iOS 26 以降。それより古い iOS では標準のぼかしに置き換える。
