# テーマを作る

設定の「一般」で表示モードをシステム・ライト・ダークから選びます。ライトとダークの配色は別々に保存され、どちらもデフォルトに戻せます。Kanagawa WaveとGitHub Darkはダーク用です。

Macでは「テーマフォルダを表示」または `nib themes-dir` で確認できる `~/.config/nib/themes/` にテーマごとのJSONファイルを置き、設定を開き直します。ファイル名から拡張子を除いた部分がIDです。英小文字、数字、ハイフンを使います。default、kanagawa-wave、github-dark は予約済みです。

例えば `paper.json` を次の内容で保存します。

```json
{
  "name": "Paper",
  "light": {
    "bg": "#faf8f2",
    "sidebar-bg": "#efede6",
    "bg-elevated": "#fffdf7",
    "text": "#282723",
    "text-secondary": "#625f58",
    "accent": "#5a6651",
    "cursor": "#5a6651",
    "selection": "#66795340"
  },
  "dark": {
    "bg": "#232220",
    "sidebar-bg": "#1c1b19",
    "bg-elevated": "#302f2b",
    "text": "#e8e5dc",
    "button-bg": "#42413c",
    "button-text": "#f8f6eb",
    "syn-string": "#b3cd92"
  }
}
```

片方のモードだけでも構いません。指定しない色は標準テーマから引き継ぎます。[色の一覧](../src/styles/tokens.css) の変数名から `--nib-` を除いた名前を使います。色は #RRGGBB または #RRGGBBAA で指定します。CSSやJavaScriptは実行されません。ファイルは64 KiBまでです。配布するときはJSONを共有してください。

CLIからは `nib config set appearance.dark_theme github-dark` と `nib config set appearance.theme dark` で切り替えられます。
