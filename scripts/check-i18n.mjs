// Lists interface texts without a Japanese translation, and translations nothing uses any more.
// Run with `pnpm check:i18n`. Texts are the literal arguments of t() plus the titles and labels
// that tables declare and t() translates where they are shown.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { ja } from "../src/i18n/ja.ts";

const root = path.resolve(import.meta.dirname, "..");
/** Files whose declared titles, labels and so on end up on screen */
const TABLES =
  /containers\/(builtin|ContainerSettings|listActions|git\/index)|keymap\/(presets|KeybindList|KeymapSettings)|components\/(StatusBar|StartPage|SettingsModal|SearchModal)|i18n\/|state\/store|editor\/renderModes|sandbox\/api/;
const SHOWN = new Set(["title", "label", "description", "category", "placeholder", "hint"]);
/** Plain string tables looked up by key */
const LOOKUPS = /^(RENDER_MODE_LABELS|PERMISSIONS|MATCH_LABELS|PANEL_TITLES|EXPLORER_TOGGLES|ERRORS|labels)$/;

const texts = new Map();
const add = (text, file) => {
  if (/[A-Za-z]{2,}/.test(text) && !texts.has(text)) texts.set(text, file);
};

const sources = fs
  .readdirSync(path.join(root, "src"), { recursive: true })
  .map(String)
  .filter((file) => /\.tsx?$/.test(file) && !file.endsWith("i18n/ja.ts"));

for (const file of sources) {
  const code = fs.readFileSync(path.join(root, "src", file), "utf8");
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);

  const addLiterals = (node) => {
    if (ts.isStringLiteralLike(node)) add(node.text, file);
    else if (ts.isConditionalExpression(node)) [node.whenTrue, node.whenFalse].forEach(addLiterals);
    else if (ts.isBinaryExpression(node)) [node.left, node.right].forEach(addLiterals);
  };
  const addValues = (node) => {
    if (ts.isStringLiteral(node) && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) {
      add(node.text, file);
    }
    ts.forEachChild(node, addValues);
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText() === "t" && node.arguments[0]) {
      addLiterals(node.arguments[0]);
    }
    if (
      TABLES.test(file) &&
      ts.isPropertyAssignment(node) &&
      SHOWN.has(node.name.getText()) &&
      ts.isStringLiteral(node.initializer)
    ) {
      add(node.initializer.text, file);
    }
    if (TABLES.test(file) && ts.isVariableDeclaration(node) && LOOKUPS.test(node.name.getText()) && node.initializer) {
      addValues(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
for (let level = 1; level <= 6; level++) add(`Heading ${level}`, "state/store.ts");

const missing = [...texts].filter(([text]) => !(text in ja));
const unused = Object.keys(ja).filter((text) => !texts.has(text));
for (const [text, file] of missing) console.log(`missing  ${file}: ${JSON.stringify(text)}`);
for (const text of unused) console.log(`unused   ${JSON.stringify(text)}`);
console.log(`${texts.size} texts, ${missing.length} missing, ${unused.length} unused`);
process.exitCode = missing.length > 0 ? 1 : 0;
