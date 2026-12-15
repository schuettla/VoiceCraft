import { useCallback, useMemo, useSyncExternalStore } from "react";
import { FALLBACK_LANG, isLang, type Lang, type LanguagePreference } from "./languages";
import { messages, type MessageKey } from "./messages";

export { LANGUAGES, type Lang, type LanguagePreference } from "./languages";
export type { MessageKey } from "./messages";

const STORAGE_KEY = "voicecraft.language";

/* ----------------------------------------------------------------- the store */

/**
 * The language lives in a tiny module-level store rather than React context so
 * `t()` also works outside components (toasts, error text, format helpers).
 * Components subscribe through `useT()` and re-render when it changes.
 *
 * It is a per-device choice kept in localStorage, not a backend preference: it
 * has to be known before the backend is up (boot and setup screens), and a
 * second machine may well want a different language. Storage is a convenience,
 * so every access is wrapped — blocked storage just means "follow the system".
 */

function readPreference(): LanguagePreference {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isLang(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

/** The first of the OS/browser's languages that we ship, else English. */
function systemLanguage(): Lang {
  const wanted = typeof navigator === "undefined" ? [] : (navigator.languages ?? [navigator.language]);
  for (const tag of wanted) {
    const base = tag?.toLowerCase().split("-")[0];
    if (isLang(base)) return base;
  }
  return FALLBACK_LANG;
}

/** The language "System default" resolves to (the OS/browser's, if we ship it). */
export function getSystemLanguage(): Lang {
  return systemLanguage();
}

function resolve(preference: LanguagePreference): Lang {
  return preference === "system" ? systemLanguage() : preference;
}

let preference: LanguagePreference = readPreference();
let language: Lang = resolve(preference);
const listeners = new Set<() => void>();

function applyToDocument() {
  if (typeof document !== "undefined") document.documentElement.lang = language;
}
applyToDocument();

export function getLanguage(): Lang {
  return language;
}

export function getLanguagePreference(): LanguagePreference {
  return preference;
}

export function setLanguagePreference(next: LanguagePreference) {
  preference = next;
  language = resolve(next);
  try {
    if (next === "system") window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* the choice just won't survive a restart */
  }
  applyToDocument();
  listeners.forEach((listener) => listener());
}

/** The OS/browser language can change while the app is open; "System default" follows it. */
if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => {
    if (preference !== "system") return;
    const next = resolve("system");
    if (next === language) return;
    language = next;
    applyToDocument();
    listeners.forEach((listener) => listener());
  });
  // Another window of the app (the dictation indicator) changed the language.
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    preference = readPreference();
    language = resolve(preference);
    applyToDocument();
    listeners.forEach((listener) => listener());
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/* ------------------------------------------------------------- translating */

export type Params = Record<string, string | number>;

/** "1 file" / "3 files": the plural form comes from the language's own rules, not "n === 1". */
function pick(key: string, lang: Lang, count: number | undefined): string | undefined {
  if (count !== undefined) {
    const category = new Intl.PluralRules(lang).select(count);
    const entry =
      (messages as Record<string, Record<Lang, string>>)[`${key}_${category}`] ??
      (messages as Record<string, Record<Lang, string>>)[`${key}_other`];
    if (entry) return entry[lang];
  }
  return (messages as Record<string, Record<Lang, string>>)[key]?.[lang];
}

/**
 * Look a message up. `{name}` placeholders are filled from `params`; a numeric
 * `count` also selects the plural variant (`key_one`, `key_other`, …).
 * Falls back to English, then to the key itself, so a gap never blanks the UI.
 */
export function t(key: MessageKey, params?: Params): string {
  const count = typeof params?.count === "number" ? params.count : undefined;
  const template = pick(key, language, count) ?? pick(key, FALLBACK_LANG, count) ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    if (value === undefined) return whole;
    return typeof value === "number" ? value.toLocaleString(language) : value;
  });
}

/** True when `key` exists — for open-ended lookups (backend-supplied names) that fall back to raw text. */
export function hasMessage(key: string): key is MessageKey {
  return key in (messages as Record<string, unknown>);
}

export type TFunction = typeof t;

/**
 * The hook every component calls: it subscribes the component to language
 * changes and returns `t`. The returned function changes identity with the
 * language, so it is safe in effect/memo dependency lists.
 */
export function useT(): TFunction {
  const current = useSyncExternalStore(subscribe, getLanguage, getLanguage);
  return useMemo(() => ((key, params) => t(key, params)) as TFunction, [current]);
}

/** The active language plus the stored preference and its setter, for the Settings picker. */
export function useLanguage() {
  const current = useSyncExternalStore(subscribe, getLanguage, getLanguage);
  const stored = useSyncExternalStore(subscribe, getLanguagePreference, getLanguagePreference);
  const set = useCallback((next: LanguagePreference) => setLanguagePreference(next), []);
  return { language: current, preference: stored, setPreference: set };
}

/* -------------------------------------------------------------- formatting */

/** A language's name in the active language ("Spanish" / "Spanisch" / "espagnol"). */
export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames([language], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function formatDate(date: Date): string {
  return date.toLocaleDateString(language);
}

export function formatDateTime(date: Date): string {
  return date.toLocaleString(language);
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return value.toLocaleString(language, options);
}

/** Locale-aware, accent-insensitive ordering for names and titles. */
export function compareText(a: string, b: string): number {
  return a.localeCompare(b, language, { sensitivity: "base", numeric: true });
}
