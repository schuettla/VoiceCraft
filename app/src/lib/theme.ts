import { useSyncExternalStore } from "react";

/**
 * The studio colour schemas from the v2 design.
 *
 * The theme is a per-device choice kept in localStorage, like the interface
 * language: it has to be known before the backend is up and before the first
 * paint. `public/theme-init.js` applies it before paint (Tauri's CSP allows no
 * inline script); this module owns the live value, the Settings hook and the
 * document attribute. The default is listed first so it leads the picker.
 */
export const THEMES = [
  "phosphor",
  "amber",
  "nocturne",
  "mono",
  "paper",
  "blueprint",
  "tape",
  "moss",
  "contrast",
  "terminal",
] as const;

export type ThemeId = (typeof THEMES)[number];

export const DEFAULT_THEME: ThemeId = "phosphor";

/** Schemas that draw on paper; they drop the `.dark` class so shadcn's light
 *  defaults apply to form controls, and the window paints light chrome. */
export const LIGHT_THEMES: readonly ThemeId[] = ["mono", "paper", "tape", "contrast"];

export function isLightTheme(theme: ThemeId): boolean {
  return LIGHT_THEMES.includes(theme);
}

const STORAGE_KEY = "voicecraft.theme";

/** Swatches for the picker (and the window chrome colour), straight from the brief. */
export const THEME_META: Record<
  ThemeId,
  { background: string; card: string; primary: string; secondary: string; border: string }
> = {
  amber: {
    background: "#0d0c0b",
    card: "#141311",
    primary: "#e89b3c",
    secondary: "#1d1b18",
    border: "#282420",
  },
  phosphor: {
    background: "#090b0d",
    card: "#101317",
    primary: "#9be858",
    secondary: "#171b21",
    border: "#222831",
  },
  nocturne: {
    background: "#0b0d14",
    card: "#121520",
    primary: "#ff6b4a",
    secondary: "#1b2030",
    border: "#252b3f",
  },
  mono: {
    background: "#ffffff",
    card: "#ffffff",
    primary: "#000000",
    secondary: "#f2f2f2",
    border: "#e7e7e8",
  },
  paper: {
    background: "#ffffff",
    card: "#ffffff",
    primary: "#0969da",
    secondary: "#f6f8fa",
    border: "#d1d9e0",
  },
  blueprint: {
    background: "#071426",
    card: "#0a1b30",
    primary: "#4cc9f0",
    secondary: "#0e2338",
    border: "#1b3a58",
  },
  tape: {
    background: "#f4efe6",
    card: "#fbf7f0",
    primary: "#c1440e",
    secondary: "#ece5d9",
    border: "#d9cfbe",
  },
  moss: {
    background: "#0b1210",
    card: "#101917",
    primary: "#a3c585",
    secondary: "#17231f",
    border: "#223028",
  },
  contrast: {
    background: "#ffffff",
    card: "#ffd500",
    primary: "#000000",
    secondary: "#f2f2f2",
    border: "#000000",
  },
  terminal: {
    background: "#050805",
    card: "#2b7544",
    primary: "#3dff7a",
    secondary: "#101810",
    border: "#3dff7a",
  },
};

function isTheme(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

function readStored(): ThemeId {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isTheme(stored)) return stored;
  } catch {
    // Private mode / blocked storage: fall back to the default.
  }
  return DEFAULT_THEME;
}

function paint(theme: ThemeId) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  const light = isLightTheme(theme);
  // shadcn components read `.dark`; the light schemas must not inherit it.
  root.classList.toggle("dark", !light);
  root.style.colorScheme = light ? "light" : "dark";
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", THEME_META[theme].background);
}

let current: ThemeId = readStored();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Apply the stored theme once at startup. Called from main.tsx. */
export function initTheme(): ThemeId {
  current = readStored();
  paint(current);
  return current;
}

export function getTheme(): ThemeId {
  return current;
}

export function setTheme(next: ThemeId) {
  if (!isTheme(next) || next === current) return;
  current = next;
  paint(next);
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // A blocked store just means the choice lasts for this run.
  }
  emit();
}

/** Subscribe to the theme. Components re-render when it changes. */
export function useTheme(): { theme: ThemeId; setTheme: (next: ThemeId) => void } {
  const theme = useSyncExternalStore(subscribe, getTheme, () => DEFAULT_THEME);
  return { theme, setTheme };
}

// A second window (or a devtools storage edit) should follow along.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    const next = isTheme(event.newValue) ? event.newValue : DEFAULT_THEME;
    if (next === current) return;
    current = next;
    paint(next);
    emit();
  });
}
