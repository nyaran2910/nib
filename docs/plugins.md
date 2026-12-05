# プラグイン

> **実験中です。** API は予告なく変わります。安定したら番号（`api`）を固定し、互換性を約束します。

プラグインは JavaScript で書き、Mac と iPhone で同じものが動きます。作り方は 3 つあります。

| 種類 | 向いているもの | 隔離 |
| --- | --- | --- |
| **`view()`**（標準） | 一覧・表・タスク・カレンダーなど。何を表示するかを返すと Nib が描く | される |
| **`mount()`** | お絵かき・図・グラフなど、自分で画面を描くもの | される |
| **エディタ拡張**（CodeMirror） | 本文の装飾や入力の動作を変えるもの | できない。今は開発用の [`window.nib`](#アプリの中で動かす-windownib) だけ |

`view()` の画面は、iPhone の画面を SwiftUI に置き換えたあとも書き直さずに使えます（[`ios-native.md`](./ios-native.md)）。

## 置き場所と許可

保管庫の `.nib/plugins/<id>/` に 2 つのファイルを置きます。保管庫と一緒に同期されます。

```json
{
  "id": "note-table",
  "name": "Note Table",
  "version": "1.0.0",
  "description": "Notes with a tag as a table",
  "api": 1,
  "permissions": ["notes:read"]
}
```

- `id` はフォルダ名と同じで、`a-z`・`0-9`・`-` だけです。`main.js` は ES モジュールで、`activate` を持つものを `export default` します。複数ファイルで作るときは 1 つにまとめます。
- **置いただけでは動きません。** 設定 → `Plugins` で、できることを見て許可します。許可は端末ごとで、`state.json` に残ります。
- 許可したあとにファイルが 1 文字でも変わると止まり、もう一度許可するまで動きません。同期で届いたコードが勝手に動くことはありません。

| 権限 | できること |
| --- | --- |
| `notes:read` | すべてのノートを読む |
| `notes:write` | ノートを書き換える・作る |
| `network` | `https` で通信する |

動く見本は [`examples/plugins/`](../examples/plugins) にあります。`note-table`（Dataview 風の表とタスク一覧）と `sketch`（お絵かき）です。

## 書き方

```js
export default {
  activate(nib) {
    const { ui } = nib;
    nib.containers.register({
      kind: "books",
      title: "Books",
      settings: [{ type: "text", key: "tag", label: "Tag", default: "book" }],
      async view({ settings }) {
        const notes = await nib.notes.list({ tag: await settings.get("tag"), sort: "year" });
        return ui.table(
          ["Title", "Year"],
          notes.map((note) => ({
            cells: [note.title, note.properties.year],
            onTap: () => nib.notes.open(note.path),
          })),
        );
      },
    });
  },
};
```

`view()` は、ノートや設定が変わるたびに呼び直されます。それ以外で描き直したいときは `refresh()`（`view` の引数）を呼びます。

### API（すべて `await` できます）

| 呼び出し | 内容 |
| --- | --- |
| `nib.notes.list({ tag, folder, sort, descending, limit, archived })` | ノートの一覧。`path` `title` `folder` `tags` `modified` `properties` `tasks`（`line` `text` `done`）を持つ。`sort` は `title` `path` `modified` かプロパティ名 |
| `nib.notes.read(path)` / `active()` | 本文。`active()` は開いているノートの `path` `title` `text` |
| `nib.notes.write(path, text)` / `create(path, text)` | 書き換え・作成 |
| `nib.notes.open(path, line?)` | エディタで開く |
| `nib.notes.onChange(fn)` | ノートが変わった・別のノートを開いた |
| `nib.storage.get(key)` / `set(key, value)` | プラグインのデータ。`main.js` の隣の `data.json` に入り、同期される |
| `nib.commands.register({ id, title, keys, when, run })` | コマンド。`<プラグイン>:<id>` になり、キーも割り当てられる |
| `nib.containers.register({ kind, title, description, icon, settings, actions, view / mount })` | パネルの画面。`settings` と `actions` の書き方は[下と同じ](#コンテナの設定と操作) |
| `nib.ui.toast(text)` | 短いお知らせ |

パスは保管庫からの相対で、`.` で始まるフォルダは読み書きできません。

### `view()` で使える部品

`ui.list(children)` `ui.group(title, children)` `ui.row(text, { detail, indent, onTap })` `ui.text(text)` `ui.heading(text)` `ui.button(text, onTap)` `ui.toggle(text, value, onChange)` `ui.input({ value, placeholder, onChange })` `ui.table(columns, rows)`

### `mount(el, { settings })`

自分のページが 1 枚もらえ、`el` の中に自由に描けます。色とフォントは CSS 変数（`--nib-bg` `--nib-text` `--nib-text-secondary` `--nib-border` `--nib-font-sans` など）で渡され、テーマを変えると追従します。iPhone では、この画面の上から横にスワイプしてもパネルは動きません。

## 隔離のしくみ

`src/plugins/sandbox/` にあります。

- プラグインは `sandbox` 付きの `iframe` の中で動きます。Nib の画面・ほかのプラグイン・Tauri の命令には触れず、`api.ts` にある呼び出しだけが届きます。権限はそこで毎回確かめます。
- `network` のないプラグインは、`fetch`・画像・WebSocket・WebRTC・ページ移動のどれでも外へ出られません。`frame.ts` の CSP と、`index.html` の `frame-src 'none'` が止めています。**この 2 つは緩めないでください。**
- `view()` が返すものは文字として描くので、HTML は入り込みません。
- 完全な壁ではありません。重い処理でアプリを遅くすることはでき、通信先の名前解決のような細い抜け道までは塞いでいません。信頼できないプラグインは許可しないでください。

## 次に作るもの

1. 本文のコードブロックに `view()` を埋め込む（Dataview のように使う）。
2. カレンダーなど、別の種類のプラグインを公開 API だけで作り、足りないものを足す。
3. API を固定し、配り方を決める。

## アプリの中で動かす (`window.nib`)

組み込み機能と開発用の入口です。隔離されず、アプリと同じことが何でもできます。エディタ拡張（CodeMirror）は今のところここからだけ登録できます。

### グローバルエントリポイント

アプリ起動後、`window.nib` に以下が公開されます：

- `window.nib.api`: 名前空間付き `NibPluginAPI`
- `window.nib.registerPlugin(plugin: NibPlugin): Promise<void>`
- `window.nib.unregisterPlugin(pluginId: string): Promise<void>`

すべての登録関数は `Disposable`（`() => void`）を返し、`unregisterPlugin` 時に全リソースが自動解放されます。

### API 名前空間

| 名前空間 | 主なメソッド |
| --- | --- |
| `api.commands` | `register(cmd)`, `execute(id)`, `list()`（Command Palette & Hotkeys 設定へ自動統合） |
| `api.containers` | `register(def)`, `list()`, `settings(kind)`（空 Pane の Container 検索ピッカー・D&D・セッション保存・設定画面へ自動統合） |
| `api.editor` | `registerExtension(id, cm6Ext)`, `getActiveView()`, `getContent()`, `setContent(text)` |
| `api.workspace` | `getRootDir()`, `getActiveFilePath()`, `openFile(path, line?)`, `getLayout()`, `togglePanel()`, `splitPane()`, `openContainer(kind)`, `on(event, handler)` |
| `api.sessions` | `list()`, `getCurrent()`, `saveSnapshot(name?)`, `restore(id)`, `createNamed(name, fromCurrent?)`, `delete(id)` |
| `api.ui` | `showToast(msg)`, `registerStatusBarItem(item)` |
| `api.config` | `get()`, `update(nextConfig)` |

### イベント一覧 (`api.workspace.on`)

- `"file:open"` `{ path }`
- `"file:save"` `{ path }`
- `"editor:change"` `{ path, content }`
- `"layout:change"` `{ activePaneId, focusedPanel }`
- `"session:switch"` `{ sessionId, name }`
- `"session:save"` `{ sessionId, name }`
- `"config:change"` `{ config }`

### コンテナの設定と操作

組み込みの Explorer / Properties もプラグインのコンテナも、同じ登録口（`ContainerDefinition`）を通ります。中身は `mount(el, ctx)` で自由に描けます。設定とキー操作は宣言するだけで、設定画面・`config.toml`・プリセット・キーの変更まで揃います。

```ts
api.containers.register({
  kind: "my-outline:view",
  title: "Outline",
  description: "Headings of the open note",
  icon: "<svg …>…</svg>",
  settings: [
    { type: "number", key: "depth", label: "Levels", default: 3, min: 1, max: 6 },
    { type: "toggle", key: "numbers", label: "Number headings", default: false },
  ],
  actions: [
    { id: "down", title: "Move Down", keys: { default: "Down", hybrid: ["j", "Ctrl-n"], vim: "j", emacs: "Ctrl-n" } },
  ],
  mount(el, ctx) {
    const render = () => {
      const depth = ctx.settings.get<number>("depth");
      // …
    };
    render();
    ctx.settings.onChange(render);
    ctx.onAction({ down: () => {/* … */} });
  },
});
```

- 設定の種類は `toggle` / `select` / `number` / `text` / `list` と、自分で描く `custom` です。値は `[containers."my-outline:view"]` に保存されます。
- 操作（`actions`）は `my-outline:view:down` という ID のコマンドになり、そのコンテナにフォーカスがある間だけ働きます。
- 既存の種類（`explorer` など）で登録すると、プラグインを外すまで中身を差し替えられます。
- コマンドにも `keys`（プリセット別のキー）と `when`（使える場所）を付けられます。書き方は [`configuration.md`](./configuration.md#キーバインド) と同じです。

### 最小プラグイン例（カスタムコンテナ＋コマンド＋ステータスバー）

```ts
await window.nib?.registerPlugin({
  manifest: {
    id: "my-outline",
    name: "Outline",
    version: "0.1.0",
    main: "main.js",
  },
  activate(api) {
    api.containers.register({
      kind: "my-outline:view",
      title: "Outline",
      keywords: ["outline", "toc", "headings"],
      mount(el, ctx) {
        const render = () => {
          const headings = ctx.api.editor
            .getContent()
            .split("\n")
            .filter((l) => /^#{1,6}\s/.test(l));
          el.textContent = headings.join("\n") || "No headings";
        };
        render();
        return ctx.api.workspace.on("file:open", render);
      },
    });

    api.commands.register({
      id: "my-outline:open",
      title: "Open Outline",
      category: "Outline",
      run: () => api.workspace.openContainer("my-outline:view"),
    });

    api.ui.registerStatusBarItem({
      id: "badge",
      text: "Outline",
      align: "right",
      onClick: () => api.workspace.openContainer("my-outline:view"),
    });
  },
});
```
