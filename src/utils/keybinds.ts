const CODE_TO_TOKEN: Record<string, string> = {
  Period: ".",
  Comma: ",",
  BracketLeft: "[",
  BracketRight: "]",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  Minus: "-",
  Equal: "=",
  Backslash: "\\",
  Backquote: "`",
  Space: "Space",
  Enter: "Enter",
  Tab: "Tab",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
};

const PUNCT_CODE_MAP: Record<string, { code: string; shifted?: string }> = {
  ".": { code: "Period", shifted: ">" },
  ",": { code: "Comma", shifted: "<" },
  "[": { code: "BracketLeft", shifted: "{" },
  "]": { code: "BracketRight", shifted: "}" },
  "/": { code: "Slash", shifted: "?" },
  ";": { code: "Semicolon", shifted: ":" },
  "'": { code: "Quote", shifted: '"' },
  "-": { code: "Minus", shifted: "_" },
  "=": { code: "Equal", shifted: "+" },
  "\\": { code: "Backslash", shifted: "|" },
  "`": { code: "Backquote", shifted: "~" },
};

const SPECIAL_CODE_MAP: Record<string, string> = {
  left: "ArrowLeft",
  arrowleft: "ArrowLeft",
  right: "ArrowRight",
  arrowright: "ArrowRight",
  up: "ArrowUp",
  arrowup: "ArrowUp",
  down: "ArrowDown",
  arrowdown: "ArrowDown",
  space: "Space",
  enter: "Enter",
  tab: "Tab",
};

const MODIFIER_KEYS = new Set([
  "Meta",
  "Control",
  "Shift",
  "Alt",
  "AltGraph",
  "CapsLock",
  "Dead",
  "OS",
]);

const MOD_TOKENS = new Set(["mod", "ctrl", "shift", "alt"]);

export interface ParsedKeybinding {
  mod: boolean;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const platform = (uaData?.platform ?? navigator.platform ?? navigator.userAgent ?? "").toUpperCase();
  return platform.includes("MAC") || platform.includes("IPHONE") || platform.includes("IPAD");
}

/** The modifiers a binding asks for on this computer. */
export interface PhysicalChord {
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

/**
 * Bindings are written the Mac way. On Windows and Linux ⌘ (Mod) becomes Ctrl and ⌃ (Ctrl) becomes
 * Alt, so the Emacs-style keys stay off Ctrl-C, Ctrl-V and the like. ⌥ (Alt) then becomes Alt+Shift,
 * or Ctrl+Alt next to ⌘, so it does not land on the same keys as ⌃. Ctrl-Tab stays Ctrl-Tab: Alt-Tab
 * belongs to the system.
 */
export function physicalChord(parsed: ParsedKeybinding, isMac = isMacPlatform()): PhysicalChord {
  if (isMac) return { meta: parsed.mod, ctrl: parsed.ctrl, alt: parsed.alt, shift: parsed.shift };
  const tabCtrl = parsed.ctrl && parsed.key === "tab";
  return {
    meta: false,
    ctrl: parsed.mod || tabCtrl,
    alt: (parsed.ctrl && !tabCtrl) || parsed.alt,
    shift: parsed.shift || (parsed.alt && !parsed.mod),
  };
}

/**
 * Safely parses bindings including literal minus (`Mod--`, `Mod-Shift--`).
 */
export function parseKeybinding(binding: string): ParsedKeybinding | null {
  const trimmed = binding.trim();
  if (!trimmed) return null;

  let mod = false;
  let ctrl = false;
  let shift = false;
  let alt = false;
  let rest = trimmed;

  while (true) {
    const dash = rest.indexOf("-");
    if (dash <= 0) break;
    const head = rest.slice(0, dash).trim().toLowerCase();
    if (!MOD_TOKENS.has(head)) break;
    if (head === "mod") mod = true;
    else if (head === "ctrl") ctrl = true;
    else if (head === "shift") shift = true;
    else if (head === "alt") alt = true;
    rest = rest.slice(dash + 1);
  }

  const token = rest.trim();
  if (!token) return null;
  // "G" on its own is Shift-g; with other modifiers the case never mattered
  if (/^[A-Z]$/.test(token) && !mod && !ctrl && !alt) shift = true;
  return { mod, ctrl, shift, alt, key: token.toLowerCase() };
}

function matchesKeyToken(e: KeyboardEvent, key: string): boolean {
  if (e.key.toLowerCase() === key) return true;
  const special = SPECIAL_CODE_MAP[key];
  if (special) return e.code === special || e.key === special;
  const punct = PUNCT_CODE_MAP[key];
  if (punct) {
    return e.code === punct.code || (punct.shifted !== undefined && e.key === punct.shifted);
  }
  if (key.length === 1 && key >= "a" && key <= "z") {
    return e.code === `Key${key.toUpperCase()}`;
  }
  if (key.length === 1 && key >= "0" && key <= "9") {
    return e.code === `Digit${key}`;
  }
  if (/^f([1-9]|1[0-2])$/.test(key)) {
    return e.key.toLowerCase() === key || e.code.toLowerCase() === key;
  }
  return false;
}

export function matchesKeybinding(e: KeyboardEvent, binding: string): boolean {
  const parsed = parseKeybinding(binding);
  if (!parsed) return false;

  const want = physicalChord(parsed);
  const held = e.metaKey === want.meta && e.ctrlKey === want.ctrl && e.altKey === want.alt;
  // "?" or ":" already say which key was typed, whatever Shift it took on this keyboard layout
  if (/^[^a-z0-9\s]$/.test(parsed.key) && !PUNCT_CODE_MAP[parsed.key]) {
    return held && e.key === parsed.key;
  }
  return held && e.shiftKey === want.shift && matchesKeyToken(e, parsed.key);
}

/** Writes the pressed keys the way bindings are stored, e.g. "Mod-Shift-f", "j" or "Space". */
export function eventToChord(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const isMac = isMacPlatform();
  const parts: string[] = [];
  let shift = e.shiftKey;

  if (isMac) {
    if (e.metaKey) parts.push("Mod");
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
  } else if (e.ctrlKey && !e.altKey && e.code === "Tab") {
    parts.push("Ctrl");
  } else {
    // Written back the Mac way, as physicalChord reads it
    if (e.ctrlKey) parts.push("Mod");
    if (e.altKey && e.ctrlKey) parts.push("Alt");
    else if (e.altKey && e.shiftKey) {
      parts.push("Alt");
      shift = false;
    } else if (e.altKey) parts.push("Ctrl");
  }
  if (shift) parts.push("Shift");

  let keyToken = "";
  if (CODE_TO_TOKEN[e.code]) {
    keyToken = CODE_TO_TOKEN[e.code];
  } else if (e.code.startsWith("Key") && e.code.length === 4) {
    keyToken = e.code.slice(3).toLowerCase();
  } else if (e.code.startsWith("Digit") && e.code.length === 6) {
    keyToken = e.code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(e.key)) {
    keyToken = e.key;
  } else if (e.key.length === 1) {
    keyToken = e.key.toLowerCase();
  } else {
    keyToken = e.key;
  }

  if (!keyToken) return null;
  parts.push(keyToken);
  return parts.join("-");
}

/** Splits "Ctrl-x Ctrl-s" into its chords. */
export const splitSequence = (keys: string): string[] => keys.trim().split(/\s+/).filter(Boolean);

/** True for a chord that would type or edit text: no Cmd, Ctrl or Alt held, and not an F key. */
export function isPlainChord(chord: string): boolean {
  const parsed = parseKeybinding(chord);
  return Boolean(
    parsed && !parsed.mod && !parsed.ctrl && !parsed.alt && !/^f([1-9]|1[0-2])$/.test(parsed.key),
  );
}

const NAMED_CAPS: Record<string, string> = {
  escape: "Esc",
  pagedown: "PgDn",
  pageup: "PgUp",
  home: "Home",
  end: "End",
  delete: "Del",
};

/** Key caps of one chord, e.g. ["⌘", "S"]. */
export function formatKeyCaps(binding: string, macOverride?: boolean): string[] {
  const parsed = parseKeybinding(binding);
  if (!parsed) return [];
  const isMac = macOverride ?? isMacPlatform();
  const caps: string[] = [];
  if (isMac) {
    if (parsed.mod) caps.push("⌘");
    if (parsed.ctrl) caps.push("⌃");
    if (parsed.alt) caps.push("⌥");
    if (parsed.shift) caps.push("⇧");
  } else {
    const keys = physicalChord(parsed, false);
    if (keys.ctrl) caps.push("Ctrl");
    if (keys.alt) caps.push("Alt");
    if (keys.shift) caps.push("Shift");
  }

  const k = parsed.key;
  if (k === "left" || k === "arrowleft") caps.push("←");
  else if (k === "right" || k === "arrowright") caps.push("→");
  else if (k === "up" || k === "arrowup") caps.push("↑");
  else if (k === "down" || k === "arrowdown") caps.push("↓");
  else if (k === "enter") caps.push(isMac ? "↩" : "Enter");
  else if (k === "backspace") caps.push(isMac ? "⌫" : "Backspace");
  else if (k === "space") caps.push("Space");
  else if (k === "tab") caps.push("Tab");
  else if (NAMED_CAPS[k]) caps.push(NAMED_CAPS[k]);
  else caps.push(k.length === 1 ? k.toUpperCase() : k.toUpperCase());
  return caps;
}

export function formatShortcutInline(binding: string): string {
  const joiner = isMacPlatform() ? "" : "+";
  return splitSequence(binding)
    .map((chord) => formatKeyCaps(chord).join(joiner))
    .join(" ");
}

const QUERY_MOD_ALIAS: Record<string, string> = {
  cmd: "mod",
  command: "mod",
  meta: "mod",
  super: "mod",
  win: "mod",
  mod: "mod",
  "⌘": "mod",
  ctrl: "ctrl",
  control: "ctrl",
  "⌃": "ctrl",
  alt: "alt",
  opt: "alt",
  option: "alt",
  "⌥": "alt",
  shift: "shift",
  "⇧": "shift",
  left: "left",
  "←": "left",
  arrowleft: "left",
  right: "right",
  "→": "right",
  arrowright: "right",
  up: "up",
  "↑": "up",
  arrowup: "up",
  down: "down",
  "↓": "down",
  arrowdown: "down",
  enter: "enter",
  return: "enter",
  "↩": "enter",
  space: "space",
  tab: "tab",
  comma: ",",
  period: ".",
  dot: ".",
  slash: "/",
  backslash: "\\",
  minus: "-",
  dash: "-",
};

/**
 * Matches user search queries like "cmd f", "cmd+shift+f", "⌘k", "opt right", "ctrl alt h"
 * against a stored keybinding string (e.g. "Mod-Shift-f", "Mod-Alt-Right").
 */
export function matchesKeybindQuery(binding: string, rawQuery: string): boolean {
  const chords = splitSequence(binding);
  if (chords.length > 1) return chords.some((chord) => matchesKeybindQuery(chord, rawQuery));

  const q = rawQuery.trim().toLowerCase();
  if (!q || !binding) return false;

  if (binding.toLowerCase().includes(q)) return true;

  const capsStr = formatKeyCaps(binding).join("").toLowerCase();
  if (capsStr && capsStr.includes(q.replace(/\s+/g, ""))) return true;

  const parsed = parseKeybinding(binding);
  if (!parsed) return false;

  const bindingTokens = new Set<string>();
  if (parsed.mod) bindingTokens.add("mod");
  const keys = physicalChord(parsed);
  if (isMacPlatform() ? parsed.ctrl : keys.ctrl) bindingTokens.add("ctrl");
  if (isMacPlatform() ? parsed.alt : keys.alt) bindingTokens.add("alt");
  if (isMacPlatform() ? parsed.shift : keys.shift) bindingTokens.add("shift");
  bindingTokens.add(parsed.key);

  // Split compact Mac symbols (`⌘⇧f` -> `⌘ ⇧ f`) and whitespace / `+` separators
  const expanded = q
    .replace(/([⌘⌃⌥⇧←→↑↓])/g, " $1 ")
    .replace(/\+/g, " ")
    // Split hyphens used as separators between words (`cmd-f`, `ctrl-alt-h`) while preserving trailing literal `-`
    .replace(/([a-z0-9⌘⌃⌥⇧])-(?=[a-z0-9.,/\\[\]])/g, "$1 ");

  const rawParts = expanded.split(/\s+/).filter(Boolean);
  if (rawParts.length === 0) return false;

  return rawParts.every((part) => {
    const norm = QUERY_MOD_ALIAS[part] ?? part;
    if (bindingTokens.has(norm)) return true;
    // Allow prefix match on named keys like "rig" -> "right"
    if (norm.length >= 2) {
      for (const bt of bindingTokens) {
        if (bt.startsWith(norm)) return true;
      }
    }
    return false;
  });
}
