# プラグイン・拡張機能 API (`window.nib`)

Nib は Obsidian と VS Code の拡張アーキテクチャを参考に、すべての機能を統一的な **Disposable ベースの Plugin API** として公開しています。

## グローバルエントリポイント

アプリ起動後、`window.nib` に以下が公開されます：

- `window.nib.api`: 名前空間付き `NibPluginAPI`
- `window.nib.registerPlugin(plugin: NibPlugin): Promise<void>`
- `window.nib.unregisterPlugin(pluginId: string): Promise<void>`

すべての登録関数は `Disposable`（`() => void`）を返し、`unregisterPlugin` 時に全リソースが自動解放されます。

## API 名前空間

| 名前空間 | 主なメソッド |
| --- | --- |
| `api.commands` | `register(cmd)`, `execute(id)`, `list()`（Command Palette & Hotkeys 設定へ自動統合） |
| `api.containers` | `register(def)`, `list()`, `settings(kind)`（空 Pane の Container 検索ピッカー・D&D・セッション保存・設定画面へ自動統合） |
| `api.editor` | `registerExtension(id, cm6Ext)`, `getActiveView()`, `getContent()`, `setContent(text)` |
| `api.workspace` | `getRootDir()`, `getActiveFilePath()`, `openFile(path, line?)`, `getLayout()`, `togglePanel()`, `splitPane()`, `openContainer(kind)`, `on(event, handler)` |
| `api.sessions` | `list()`, `getCurrent()`, `saveSnapshot(name?)`, `restore(id)`, `createNamed(name, fromCurrent?)`, `delete(id)` |
| `api.ui` | `showToast(msg)`, `registerStatusBarItem(item)` |
| `api.config` | `get()`, `update(nextConfig)` |

## イベント一覧 (`api.workspace.on`)

- `"file:open"` `{ path }`
- `"file:save"` `{ path }`
- `"editor:change"` `{ path, content }`
- `"layout:change"` `{ activePaneId, focusedPanel }`
- `"session:switch"` `{ sessionId, name }`
- `"session:save"` `{ sessionId, name }`
- `"config:change"` `{ config }`

## コンテナの設定と操作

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

## 最小プラグイン例（カスタムコンテナ＋コマンド＋ステータスバー）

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
