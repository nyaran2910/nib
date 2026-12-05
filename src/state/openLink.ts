import { t } from "../i18n";
import { translateError } from "../i18n/messages";
import { confirmDialog, openUrl, rereadNote } from "./ipc";

interface LinkContext {
  root: string | null;
  /** The note the link is in */
  notePath: string | null;
  openFile: (path: string, line?: number | null) => Promise<void>;
  openExternal: (path: string) => Promise<void>;
  isBinary: (name: string) => boolean;
  showToast: (message: string) => void;
}

/** Schemes that open without asking. Any other one starts some app, and notes can come from others. */
const USUAL_SCHEMES = ["http", "https", "mailto", "tel"];

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

function resolve(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** Headings are linked the way GitHub does it: `## My Plan!` is `#my-plan`. */
const slug = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

function headingLine(markdown: string, heading: string): number | null {
  const at = markdown
    .split("\n")
    .findIndex((line) => /^#{1,6}\s/.test(line) && slug(line.replace(/^#+/, "")) === slug(heading));
  return at < 0 ? null : at + 1;
}

/** Opens what a link in a note points to: a web address, a file of the vault, or a heading. */
export async function openNoteLink(href: string, context: LinkContext): Promise<void> {
  const { notePath, openFile, openExternal, isBinary, showToast } = context;
  const target = href.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(target)?.[1].toLowerCase();
  if (scheme) {
    const question = `${t("Open this link in another app?")}\n\n${target}`;
    if (!USUAL_SCHEMES.includes(scheme) && !(await confirmDialog(question, t("Open")))) return;
    await openUrl(target).catch((error) => showToast(translateError(error)));
    return;
  }

  const [file, heading] = target.split("#").map(decode);
  const root = context.root && resolve(context.root);
  const folder = notePath?.split("/").slice(0, -1).join("/");
  const places = (file.startsWith("/") ? [root] : [folder, root])
    .filter((base) => base !== null && base !== undefined)
    .map((base) => resolve(`${base}/${file}`))
    // A link cannot reach files outside the vault
    .filter((path) => root && path.startsWith(`${root}/`));
  let found = file ? null : notePath;
  for (const path of places.flatMap((place) => [place, `${place}.md`])) {
    if (found || !file) break;
    if (isBinary(path)) return openExternal(path);
    if ((await rereadNote(path).catch(() => null)) !== null) found = path;
  }
  if (!found) return showToast(t("There is no “{name}”", { name: file }));
  await openFile(found, heading ? headingLine((await rereadNote(found)) ?? "", heading) : null);
}
