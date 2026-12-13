/** The interface languages. Add a code here and TypeScript lists every message still missing it. */
export const LANGUAGES = [
  { code: "en", name: "English" },
  { code: "de", name: "Deutsch" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
  { code: "it", name: "Italiano" },
] as const;

export type Lang = (typeof LANGUAGES)[number]["code"];

/** What the user picks: a language, or "follow the operating system". */
export type LanguagePreference = Lang | "system";

export const FALLBACK_LANG: Lang = "en";

/** One message in every language. A missing language is a type error, not a runtime hole. */
export type Entry = Record<Lang, string>;

/** Identity helper: keeps the literal keys so `MessageKey` can be derived from them. */
export function defineMessages<const T extends Record<string, Entry>>(messages: T): T {
  return messages;
}

export function isLang(value: unknown): value is Lang {
  return LANGUAGES.some((language) => language.code === value);
}
