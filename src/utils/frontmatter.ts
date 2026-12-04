/**
 * Reads and edits a note's YAML frontmatter one property at a time. Everything that is not being
 * changed, including comments, quoting and nested values, is written back exactly as it was.
 */
export type PropertyValue = string | string[] | boolean;
export type PropertyKind = "text" | "list" | "toggle" | "complex";

export interface Property {
  key: string;
  kind: PropertyKind;
  value: PropertyValue;
  /** Comments and blank lines above the property */
  before: string[];
  lines: string[];
}

interface Document {
  properties: Property[];
  /** Comments after the last property */
  tail: string[];
  body: string;
  eol: string;
}

const LIST_KEYS = new Set(["tags", "tag", "aliases", "alias", "cssclasses"]);
const KEY_LINE = /^(?:"([^"]+)"|'([^']+)'|([^\s#"'\-[\]{}:][^:]*?|-[^\s:][^:]*?))\s*:(?:[ \t]+(.*))?$/;
const NEEDS_QUOTES = /^[\s[\]{}&*!|>'"%@`#,]|^[-?:](?:\s|$)|:\s|\s#|:$|\s$/;

const isListKey = (key: string) => LIST_KEYS.has(key.toLowerCase());

function unquote(raw: string): string {
  const text = raw.trim();
  if (/^".*"$/.test(text) && text.length > 1) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return text.slice(1, -1);
    }
  }
  if (/^'.*'$/.test(text) && text.length > 1) return text.slice(1, -1).replace(/''/g, "'");
  return text;
}

const quote = (text: string, force = false): string =>
  force || NEEDS_QUOTES.test(text) ? JSON.stringify(text) : text;

const isQuoted = (raw: string): boolean => /^\s*["']/.test(raw);

/** Splits `a, "b, c"`; null when something other than plain items is nested inside. */
function splitFlowList(inner: string): string[] | null {
  const items = inner.match(/\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,\s][^,]*)/g) ?? [];
  if (items.some((item) => !isQuoted(item) && /[[\]{}]/.test(item))) return null;
  return items.map((item) => item.trim()).filter(Boolean);
}

/** Cuts a trailing comment off an unquoted value. */
const withoutComment = (text: string): string =>
  isQuoted(text) ? text.trim() : text.replace(/\s+#.*$/, "").trim();

function readValue(key: string, inline: string, rest: string[]): Pick<Property, "kind" | "value"> {
  const nested = rest.filter((line) => line.trim() && !line.trim().startsWith("#"));
  const complex = { kind: "complex" as const, value: [inline, ...rest].join("\n").trim() };

  if (nested.length > 0) {
    const items = nested.map((line) => /^\s*-(?:\s+(.*))?$/.exec(line));
    const plain = items.every((m) => m && !/^[^"'\s][^"']*:\s/.test(`${m[1] ?? ""} `));
    if (inline || !plain) return complex;
    return { kind: "list", value: items.map((m) => unquote(withoutComment(m?.[1] ?? ""))) };
  }

  const text = withoutComment(inline);
  if (/^\[.*\]$/.test(text)) {
    const items = splitFlowList(text.slice(1, -1));
    return items ? { kind: "list", value: items.map(unquote) } : complex;
  }
  if (/^[[{|>&*!]/.test(text)) return complex;
  if (isListKey(key)) {
    const items = isQuoted(text) ? [unquote(text)] : text.split(/[,\s]+/).filter(Boolean);
    return { kind: "list", value: items };
  }
  if (/^(true|false)$/i.test(text)) return { kind: "toggle", value: /^true$/i.test(text) };
  return { kind: "text", value: unquote(text) };
}

function parse(markdown: string): Document {
  const eol = markdown.startsWith("---\r\n") ? "\r\n" : "\n";
  const none = { properties: [], tail: [], body: markdown, eol };
  if (!markdown.startsWith(`---${eol}`)) return none;
  const lines = markdown.split(eol);
  const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
  if (end < 0) return none;

  const properties: Property[] = [];
  let loose: string[] = [];
  for (const line of lines.slice(1, end)) {
    const match = KEY_LINE.exec(line);
    if (match) {
      const key = (match[1] ?? match[2] ?? match[3]).trim();
      properties.push({ key, kind: "text", value: "", before: loose, lines: [line] });
      loose = [];
    } else if (properties.length > 0 && (/^\s+\S/.test(line) || /^-(\s|$)/.test(line))) {
      properties[properties.length - 1].lines.push(...loose, line);
      loose = [];
    } else {
      loose.push(line);
    }
  }
  for (const property of properties) {
    const inline = KEY_LINE.exec(property.lines[0])?.[4] ?? "";
    Object.assign(property, readValue(property.key, inline, property.lines.slice(1)));
  }
  return { properties, tail: loose, body: lines.slice(end + 1).join(eol), eol };
}

function write(doc: Document): string {
  const yaml = [...doc.properties.flatMap((p) => [...p.before, ...p.lines]), ...doc.tail];
  if (yaml.every((line) => !line.trim())) return doc.body;
  return ["---", ...yaml, "---", doc.body].join(doc.eol);
}

function propertyLines(key: string, value: PropertyValue, previous?: Property): string[] {
  const name = /[:#]|^\s|\s$/.test(key) ? JSON.stringify(key) : key;
  if (typeof value === "boolean") return [`${name}: ${value}`];
  if (typeof value === "string") {
    const wasQuoted = previous?.kind === "text" && isQuoted(previous.lines[0].replace(/^[^:]*:/, ""));
    return [value ? `${name}: ${quote(value, wasQuoted)}` : `${name}:`];
  }
  const oldItems = previous?.lines.slice(1).filter((line) => /^\s*-/.test(line)) ?? [];
  const wasFlow = previous?.kind === "list" && oldItems.length === 0 && previous.lines[0].includes("[");
  const asWritten = new Map(
    oldItems.map((line) => [unquote(withoutComment(line.replace(/^\s*-/, ""))), line]),
  );
  const quoted = oldItems.length > 0 && oldItems.every((line) => isQuoted(line.replace(/^\s*-/, "")));
  if (value.length === 0) return [wasFlow ? `${name}: []` : `${name}:`];
  if (wasFlow) return [`${name}: [${value.map((v) => quote(v, /,/.test(v))).join(", ")}]`];
  const indent = /^\s*/.exec(oldItems[0] ?? "  ")?.[0] ?? "  ";
  return [
    `${name}:`,
    ...value.map((v) => asWritten.get(v) ?? `${indent}- ${quote(v, quoted)}`),
  ];
}

export const readProperties = (markdown: string): Property[] => parse(markdown).properties;

export function setProperty(markdown: string, index: number, value: PropertyValue): string {
  const doc = parse(markdown);
  const property = doc.properties[index];
  if (!property || property.kind === "complex") return markdown;
  property.lines = propertyLines(property.key, value, property);
  return write(doc);
}

export function renameProperty(markdown: string, index: number, key: string): string {
  const doc = parse(markdown);
  const property = doc.properties[index];
  if (!property || !key.trim()) return markdown;
  const name = propertyLines(key.trim(), "")[0].slice(0, -1);
  const inline = KEY_LINE.exec(property.lines[0])?.[4];
  property.lines[0] = inline === undefined ? `${name}:` : `${name}: ${inline}`;
  return write(doc);
}

export function addProperty(markdown: string, key: string, value: PropertyValue): string {
  const doc = parse(markdown);
  const name = key.trim();
  if (!name) return markdown;
  const list = isListKey(name) && typeof value === "string";
  const initial = list ? value.split(/[,\s]+/).filter(Boolean) : value;
  doc.properties.push({
    key: name,
    kind: "text",
    value: initial,
    before: [],
    lines: propertyLines(name, initial),
  });
  return write(doc);
}

export function removeProperty(markdown: string, index: number): string {
  const doc = parse(markdown);
  doc.properties.splice(index, 1);
  return write(doc);
}

const sameTag = (a: string, b: string): boolean =>
  a.replace(/^#/, "").toLowerCase() === b.toLowerCase();

const tagsOf = (doc: Document): number =>
  doc.properties.findIndex((p) => /^tags?$/i.test(p.key) && p.kind === "list");

export function hasTag(markdown: string, tag: string): boolean {
  const doc = parse(markdown);
  const tags = doc.properties[tagsOf(doc)];
  return Array.isArray(tags?.value) && tags.value.some((v) => sameTag(v, tag));
}

export function withTag(markdown: string, tag: string, on: boolean): string {
  if (hasTag(markdown, tag) === on) return markdown;
  const doc = parse(markdown);
  const index = tagsOf(doc);
  if (index < 0) return on ? addProperty(markdown, "tags", [tag]) : markdown;
  const current = doc.properties[index].value as string[];
  const next = on ? [...current, tag] : current.filter((v) => !sameTag(v, tag));
  return next.length > 0 ? setProperty(markdown, index, next) : removeProperty(markdown, index);
}
