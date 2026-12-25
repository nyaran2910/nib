# 設定・コマンド・キーバインド

## 3 層設定アーキテクチャ

同期競合や 1 Vault 制限を避けるため、設定と状態を 3 層に分離しています。

| 層 | 保存先 | 同期 | 用途 |
| --- | --- | --- | --- |
| 1. グローバル設定 | `~/.config/nib/config.toml` | dotfiles 等 | テーマ、UI 表示切替、レンダリング・行番号・表示幅、Vim、Explorer 操作モード、キーバインド、画像保存先 |
| 2. フォルダ固有設定（任意） | `<folder>/.nib/config.toml` | Vault と一緒に同期 | 存在する場合のみグローバル設定を上書き。フォルダのアーカイブ（`archived = true`）もここ |
| 3. 端末ローカル状態 | `~/.local/state/nib/state.json` | **同期しない** | サイドパネル開閉、最近開いたパス、最終ファイル |
| 認証情報（端末ローカル） | `~/.local/state/nib/credentials.json` | **同期しない** | Cloudflare R2 API キー（Unix `0600` 権限） |
| ウィンドウ（端末ローカル、Mac） | `~/.local/state/nib/windows.json` | **同期しない** | 最後に閉じたウィンドウと、`Close Window` で閉じたウィンドウ（フォルダ・パネル・Pane・タブ・未保存の本文） |

## 新しいウィンドウ

新しいウィンドウは空のタブで始まります。閉じたウィンドウを戻すかどうかは `startup_behavior`（設定画面 → `General` → `New window`）で決めます。

| 値 | 新しいウィンドウに出るもの |
| --- | --- |
| `"empty"` | いつも空のタブ |
| `"restore"` | 最後に閉じたウィンドウ（閉じ方は問わない） |
| `"close_window"`（デフォルト） | `Close Window`（`nib:close-window`、`Cmd+Shift+W`）で閉じたウィンドウだけ。それ以外の閉じ方なら空 |

- `Close Window` は編集中のノートを保存し、確認なしでウィンドウを閉じます。
- 戻したウィンドウは 1 回で使い切ります。同じ状態のウィンドウが何度も開くことはありません。
- 対象は、ノートを指定せずに開くウィンドウです。アプリの起動、Dock から開いたとき、`New Window`（`Cmd+Shift+N`）が当たります。ノートやタブを別ウィンドウに出したとき、コマンドラインでフォルダを指定したときは戻しません。
- 閉じるボタンでウィンドウを閉じるとき、名前のないノートに書きかけがあって、次のウィンドウで戻らない設定なら、破棄してよいか確認します。
- `Cmd+Q` で終了したときは、いちばん手前にあったウィンドウを「最後に閉じたウィンドウ」として残します。
- スマホは 1 画面なので、この設定はありません。前回開いていたノートを開きます。
- `Close Tab`（`Cmd+W`）でウィンドウの最後のタブを閉じたときの動きは `last_tab_close`（設定画面 → `General` → `Closing the last tab`）で選びます。最後のウィンドウを閉じるとアプリも終了します。

  | 値 | 最後のタブで `Cmd+W` |
  | --- | --- |
  | `"keep"` | タブを空にするだけ。ウィンドウは `Close Window`（`Cmd+Shift+W`）でだけ閉じる |
  | `"empty"` | ノートのタブは空になり、空のタブならウィンドウを閉じる |
  | `"always"`（デフォルト） | 中身があってもウィンドウを閉じる。ノートは保存し、名前のないノートの書きかけは確認してから閉じる |

- AppleScript でも開けます: `tell application "Nib" to make new window`（macOS。用語は `src-tauri/Nib.sdef`。ほかに `count windows`、`close window 1`、`quit`）。
- 以前のセッション機能（`[session]`、`sessions.json`、`Cmd+Shift+L`）はなくなりました。古い設定は読み込み時に移ります。`restore_on_startup = true` だった場合は `"close_window"`、`startup_behavior = "last_note"` だった場合は `"restore"` になります。更新後の最初の起動では、最後のセッションのウィンドウを `Close Window` で閉じたものとして 1 回だけ戻します。

## 2 カラム設定画面 & キーボード操作

`Cmd+,` で開く設定画面は 2 カラム構成で、開いた瞬間に左上の検索入力へフォーカスが合います。

- 左ナビゲーション: `Ctrl+N` / `Ctrl+P` でセクション移動、`Ctrl+L` で右側の設定項目へ移動。
- 右ペイン: `Ctrl+N` / `Ctrl+P`（または `j`/`k`）で項目移動、`Space` でチェックボックス切替 / 選択肢巡回、`Enter` で入力、`Esc` / `Ctrl+H` で戻る。

## エディタ設定

| キー | 値 | デフォルト |
| --- | --- | --- |
| `editor.render_mode` | `"rich"` / `"minimal"` / `"raw"` | `"rich"` |
| `editor.line_number_mode` | `"relative"` / `"absolute"` / `"off"` | `"off"` |
| `editor.editor_width` | `"centered"` / `"full"` | `"centered"` |
| `editor.list_indent_width` | `0.5`〜`4.0`（Markdownのリストの表示上の字下げ倍率。タブやスペースの入力数は変えない） | `2.0` |
| `editor.show_frontmatter_in_editor` | `true` / `false`（隠すときは、すぐ下の空行 1 つも一緒に隠れる） | `false` |
| `editor.vim_mode` | `true` / `false`（エディタのプリセットを選ぶと合わせて変わる） | `true` |

リストの字下げ幅は Settings → Editor → List indent width (×) または `nib config set editor.list_indent_width 2.0` で変更できます。

## Panel トグル＆フォーカス仕様

Left / Right / Bottom Panel のマスターコマンドは以下の 3 状態遷移で統一されています。

1. **閉じているとき** → Panel を開いてフォーカスを移動する。
2. **開いていてフォーカス外** → その Panel へフォーカスを移動する。
3. **開いていてフォーカス中** → その Panel を閉じ、Main Panel へフォーカスを戻す。

## 言語

`language` は `"system"`（デフォルト。OS の言語に従う）/ `"en"` / `"ja"` です。UI の文言は英語の原文をキーにした辞書（`src/i18n/ja.ts`）で訳します。言語を増やすときは、辞書を 1 つ作って `src/i18n/index.ts` の `LANGUAGES` に足します。訳がない文言は英語で表示されます。訳の漏れは `pnpm check:i18n` で確認できます。

## コンテナの設定

コンテナの設定は種類ごとに `[containers.<種類>]` に保存します。どんな項目があるかはコンテナ自身が宣言し、設定画面 → `Containers` の表示もその宣言から作られます（[`plugins.md`](./plugins.md)）。

```toml
[containers.explorer]
sort = "modified"          # name / name_desc / modified
show_archived = false
hidden_extensions = ["sh"]

[containers.properties]
layout = "columns"         # columns / stacked
```

以前の `[explorer]` / `[properties]` は、読み込み時に自動でこの形に移ります。

`tags` に `archive` を持つノートは Explorer に表示されません。右クリック → `Archive` で付け外しし、`nib:toggle-archived` で表示を切り替えます。

フォルダも右クリック → `Archive` でアーカイブできます。フォルダの中ごと隠れ、スマホのタブ一覧の最近のノートにも出ません。印はそのフォルダの `.nib/config.toml` に `archived = true` として書くので、Vault を同期するすべての端末で同じになり、フォルダの名前を変えたり動かしたりしても付いたままです。解除すると `archived` の行だけを消し、ほかの設定やコメントは残します（ほかに何もなければ `.nib/` ごと消します）。

## スマホの画面

```toml
[mobile]
left = ["explorer"]               # 左パネルのコンテナ
right = ["properties", "git"]     # 右パネル。git は GitHub 同期のときだけ出る
right_panel = true
toolbar_enabled = true
toolbar = ["nib:undo", "nib:redo", "nib:outdent", "nib:indent"]  # 編集ツールバーのコマンド
```

アプリの中では、左右のパネルの `⋯` と、設定 → `Phone`（スマホだけに出ます）から変えられます。

## キーバインド

キーは 3 つの層に付きます。

| 層 | 効く場所 | 例 |
| --- | --- | --- |
| グローバル | どこでも | `Cmd+Shift+S`（左パネル）、`Cmd+K`（検索） |
| パネル（Main / Left / Right / Bottom） | そのパネルにフォーカスがある間 | 左パネルでだけ `q` で閉じる |
| コンテナ（Editor / Explorer / Properties / Git / 検索とリスト / プラグインのコンテナ） | そのコンテナにフォーカスがある間 | Explorer の `j` / `k`、エディタの `Cmd+B` |

キーを押すと、フォーカスのあるコンテナのキー、そのパネルのキー、グローバルのキーの順に探します。パネルとコンテナは「ここでもグローバルのキーを使う」（`follow_global`）を切ると、グローバルのキーが効かなくなります。コンテナで切ると、パネルのキーも効かなくなります。

コマンドのキーは、それぞれ決まった層にあります。コンテナの操作と、エディタでしか意味のないコマンド（太字、見出し、リンクを開くなど）はそのコンテナに、それ以外はグローバルにあります。パネルやコンテナには、グローバルのコマンドにそこだけで効くキーを付けることもできます。

### プリセット

| `keymap.preset` | 内容 |
| --- | --- |
| `vim` | Neovim 風。`Space` がリーダーキーで、`Space f f` / `Space e` / `Space g g` など |
| `hybrid` | Vim の操作に、`Ctrl+N` / `Ctrl+P` / `Ctrl+F` / `Ctrl+B` などの Emacs 風のキーを加えたもの。既定 |
| `emacs` | `Ctrl-x Ctrl-s` / `Ctrl-x 3` / `Alt-x` など |

- `Cmd` のショートカットはどのプリセットでも使えます。
- コンテナごとに別のプリセットにできます。そのコンテナにフォーカスがある間は、グローバルのコマンドのキーもそのプリセットのものになります。
- エディタのプリセットを選ぶと、Vim モード（`editor.vim_mode`）も合わせて切り替わります。Vim モードは `nib:toggle-vim` や設定のエディタの項目で個別にも切り替えられます。
- 以前の `default`（マウスと `Cmd` だけ）は `hybrid` として読み込みます。プリセットができる前の設定ファイルも `hybrid` として読み込み、自分で変えたキーだけを引き継ぎます。

### 書き方

```toml
[keymap]
preset = "hybrid"

# グローバル
[keymap.bindings."nib:rename-note"]
keys = ["F2", "Ctrl-x Ctrl-r"]   # 複数指定でき、空白で区切ると続けて押すキーになる

# パネル
[keymap.panels.bottom]
follow_global = false            # このパネルではグローバルのキーを使わない

[keymap.panels.left.bindings."nib:toggle-left-panel"]
keys = ["q"]                     # 左パネルでだけ q で閉じる

# コンテナ
[keymap.containers.explorer]
preset = "vim"                   # このコンテナだけ別のプリセットにする

[keymap.containers.explorer.bindings."explorer:down"]
keys = ["j", "Down"]

[keymap.containers.editor.bindings."nib:toggle-bold"]
keys = ["Mod-b"]
```

- キーは Mac の書き方で書きます。Windows と Linux では `Mod`（⌘）が `Ctrl`、`Ctrl`（⌃）が `Alt` になります。`Alt`（⌥）は `⌃` とぶつからないよう `Alt+Shift`（`Mod` と一緒なら `Ctrl+Alt`）になります。`Ctrl-Tab` だけは `Alt+Tab` が OS のものなので `Ctrl+Tab` のままです。エディタの Emacs 風キーと Vim の Ctrl キーも同じく `Alt` で効きます。設定画面のキー表示と、キーを押して登録するときも、この読み替えに従います。
- 書いていない項目はプリセットのままです。`keys = []` でキーを外せます。
- 以前の `[containers.<種類>]` の `keymap` は `[keymap.containers.<種類>]` の `preset` に移ります。`keys_first` と、キーごとの `when` はなくなりました。
- 文字キーで始まるキーは、文字を入力している間は働きません。続けて押すキーは、最初のキーのあと少し待つと候補が表示されます。

設定画面 → `Keybinds` で、上のプリセットのあとに層を選んで変更します。コンテナの設定（`Containers`）の `Keybindings` からも、そのコンテナのキーに移れます。`Cmd+/` では全部の層のキーを一覧できます。

### 主なコマンド

| Command ID | 説明 | キー |
| --- | --- | --- |
| `nib:rename-note` | 開いているノートのタイトルを選択して名前を変更 | `F2` |
| `nib:delete-note` | 開いているノートを削除 | `Mod-Shift-Backspace` |
| `nib:duplicate-note` | 複製 | `Mod-Shift-d` |
| `nib:move-note` | フォルダへ移動 | — |
| `nib:archive-note` | アーカイブ／解除 | — |
| `nib:go-back` / `nib:go-forward` | 見ていたノートへ戻る／進む | `Ctrl--` / `Ctrl-Shift--` |
| `nib:reopen-tab` | 閉じたタブを開く | — |
| `nib:close-window` | ノートを保存して、確認なしでウィンドウを閉じる。[新しいウィンドウ](#新しいウィンドウ)で戻せる | `Mod-Shift-w` |
| `nib:toggle-bold` / `nib:toggle-italic` / `nib:toggle-code` | 太字／斜体／コード | `Mod-b` / `Mod-i` / `Mod-e` |
| `nib:heading-1` … `nib:heading-6` | 見出し | `Mod-Alt-1` … `Mod-Alt-6` |
| `nib:toggle-task` | タスクの追加／チェック | `Mod-l` |
| `nib:indent` / `nib:outdent` / `nib:line-up` / `nib:line-down` | 字下げ・行の移動 | — |
| `nib:cycle-heading` | 見出しの大きさを順に切り替え | — |
| `nib:insert-image` / `nib:insert-tag` | 画像・タグを挿入 | — |
| `nib:focus-git` | [Git コンテナ](./sync.md#git-コンテナ)を表示 | — |
| `nib:open-link` | カーソルのあるリンクを開く（Vim では `gx` も） | `Alt-Enter` |
| `nib:insert-link` / `nib:insert-date` | リンク／日付を挿入 | `Mod-Shift-k` / — |
| `nib:search-omni` / `nib:search-files` / `nib:search-content` | 検索 | `Mod-k` / `Mod-Shift-o` / `Mod-Shift-f` |
| `nib:command-palette` | コマンドパレット（すべてのコマンドを実行できる） | `Mod-Shift-p` |

全コマンドとキーの一覧は `Mod-/` で開きます。
