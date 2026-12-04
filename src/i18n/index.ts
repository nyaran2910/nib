import { createMemo, createRoot, createSignal } from "solid-js";
import { ja } from "./ja";

/**
 * UI language. English text in the code is the key, so anything not translated yet simply stays
 * English. To add a language: create its dictionary next to `ja.ts` and list it in `LANGUAGES`.
 */
export type LanguageSetting = "system" | "en" | "ja" | (string & {});

const DICTIONARIES: Record<string, Record<string, string>> = { en: {}, ja };

export const LANGUAGES: Array<{ value: LanguageSetting; label: string }> = [
  { value: "system", label: "System" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
];

const [setting, setLanguageSetting] = createSignal<LanguageSetting>("system");
const [systemLanguages, setSystemLanguages] = createSignal<readonly string[]>(
  typeof navigator === "undefined" ? [] : navigator.languages,
);
if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => setSystemLanguages(navigator.languages));
}

export { setLanguageSetting };

/** The language actually shown, with "system" resolved. */
export const language = createRoot(() =>
  createMemo(() => {
    if (setting() in DICTIONARIES) return setting();
    for (const tag of systemLanguages()) {
      const base = tag.toLowerCase().split("-")[0];
      if (base in DICTIONARIES) return base;
    }
    return "en";
  }),
);

/** Translates English UI text; `{name}` placeholders are filled from `values`. */
export function t(text: string, values?: Record<string, string | number>): string {
  const translated = DICTIONARIES[language()]?.[text] ?? text;
  if (!values) return translated;
  return translated.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
}
