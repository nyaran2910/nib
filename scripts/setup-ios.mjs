#!/usr/bin/env node
// Run after `pnpm tauri ios init`. The generated Xcode project (src-tauri/gen/apple) is not kept
// in Git, so this puts Nib's own parts into it and generates it again:
// - the Shortcuts actions in src-tauri/ios, and the header that lets them call the Rust core
// - iOS 17, which the actions need
// - the app icons for light, dark and tinted home screens
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apple = path.join(root, "src-tauri/gen/apple");
const spec = path.join(apple, "project.yml");
if (!fs.existsSync(spec)) {
  console.error("No iOS project yet. Run `pnpm tauri ios init` first.");
  process.exit(1);
}

let yml = fs.readFileSync(spec, "utf8");
/** Inserts `text` after `anchor` unless `present` shows it is already there. */
function insert(present, anchor, text) {
  if (yml.includes(present)) return;
  if (!yml.includes(anchor)) throw new Error(`project.yml has no "${anchor.trim()}" to add ${present} after`);
  yml = yml.replace(anchor, anchor + text);
}

insert("path: ../../ios", "      - path: nib_iOS\n", "      - path: ../../ios\n");
insert(
  "SWIFT_OBJC_BRIDGING_HEADER",
  "        ALWAYS_EMBED_SWIFT_STANDARD_LIBRARIES: true\n",
  '        SWIFT_OBJC_BRIDGING_HEADER: ../../ios/NibIntents.h\n        SWIFT_VERSION: "5.0"\n',
);
// The built Rust libraries are linked, not bundled; as resources, every configuration's copy
// lands on the same path ("Multiple commands produce …/libapp.a")
insert('excludes: ["**/*.a"]', "      - path: Externals\n", '        excludes: ["**/*.a"]\n');
yml = yml.replace(/(deploymentTarget:\n\s+iOS:) [\d.]+/, "$1 17.0");
fs.writeFileSync(spec, yml);

const icons = path.join(apple, "Assets.xcassets/AppIcon.appiconset");
fs.rmSync(icons, { recursive: true, force: true });
fs.cpSync(path.join(root, "src-tauri/icons/ios/AppIcon.appiconset"), icons, { recursive: true });

execFileSync("xcodegen", ["generate", "--spec", spec], { cwd: apple, stdio: "inherit" });
