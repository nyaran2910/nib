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

  const key = rest.trim().toLowerCase();
  if (!key) return null;
  return { mod, ctrl, shift, alt, key };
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

  const isMac = isMacPlatform();
  const hasMod = isMac ? e.metaKey : e.ctrlKey;
  const hasCtrl = isMac ? e.ctrlKey : e.ctrlKey && !parsed.mod;

  if (parsed.mod && parsed.ctrl) {
    return (
      e.metaKey &&
      e.ctrlKey &&
      e.shiftKey === parsed.shift &&
      e.altKey === parsed.alt &&
      matchesKeyToken(e, parsed.key)
    );
  }
  return (
    hasMod === parsed.mod &&
    hasCtrl === parsed.ctrl &&
    e.shiftKey === parsed.shift &&
    e.altKey === parsed.alt &&
    matchesKeyToken(e, parsed.key)
  );
}

/**
 * Captures a dispatchable keyboard chord.
 * Requires at least Cmd/Ctrl (`Mod` or `Ctrl`) so Shift-only / Option-only typing chords are never bound.
 */
export function eventToBindingString(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const isMac = isMacPlatform();
  const parts: string[] = [];

  let hasPrimaryMod = false;
  if (isMac) {
    if (e.metaKey) {
      parts.push("Mod");
      hasPrimaryMod = true;
    }
    if (e.ctrlKey) {
      parts.push("Ctrl");
      hasPrimaryMod = true;
    }
  } else {
    if (e.ctrlKey) {
      parts.push("Mod");
      hasPrimaryMod = true;
    }
  }
  if (!hasPrimaryMod) return null;

  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");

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

export function formatKeyCaps(binding: string, macOverride?: boolean): string[] {
  const parsed = parseKeybinding(binding);
  if (!parsed) return [];
  const isMac = macOverride ?? isMacPlatform();
  const caps: string[] = [];
  if (parsed.mod) caps.push(isMac ? "⌘" : "Ctrl");
  if (parsed.ctrl) caps.push(isMac ? "⌃" : "Ctrl");
  if (parsed.alt) caps.push(isMac ? "⌥" : "Alt");
  if (parsed.shift) caps.push(isMac ? "⇧" : "Shift");

  const k = parsed.key;
  if (k === "left" || k === "arrowleft") caps.push("←");
  else if (k === "right" || k === "arrowright") caps.push("→");
  else if (k === "up" || k === "arrowup") caps.push("↑");
  else if (k === "down" || k === "arrowdown") caps.push("↓");
  else if (k === "enter") caps.push(isMac ? "↩" : "Enter");
  else if (k === "backspace") caps.push(isMac ? "⌫" : "Backspace");
  else if (k === "space") caps.push("Space");
  else if (k === "tab") caps.push("Tab");
  else caps.push(k.length === 1 ? k.toUpperCase() : k.toUpperCase());
  return caps;
}

export function formatShortcutInline(binding: string): string {
  const caps = formatKeyCaps(binding);
  if (caps.length === 0) return "";
  return isMacPlatform() ? caps.join("") : caps.join("+");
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
  const q = rawQuery.trim().toLowerCase();
  if (!q || !binding) return false;

  if (binding.toLowerCase().includes(q)) return true;

  const capsStr = formatKeyCaps(binding).join("").toLowerCase();
  if (capsStr && capsStr.includes(q.replace(/\s+/g, ""))) return true;

  const parsed = parseKeybinding(binding);
  if (!parsed) return false;

  const bindingTokens = new Set<string>();
  if (parsed.mod) {
    bindingTokens.add("mod");
    if (!isMacPlatform()) bindingTokens.add("ctrl");
  }
  if (parsed.ctrl) bindingTokens.add("ctrl");
  if (parsed.alt) bindingTokens.add("alt");
  if (parsed.shift) bindingTokens.add("shift");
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
