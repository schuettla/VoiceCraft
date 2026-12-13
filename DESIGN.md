# VoiceCraft — Design System

> a tactile studio instrument with three selectable colour schemas, built on shadcn/ui

**Themes:** six dark schemas and four light ones live on `[data-theme]` and are picked in **Settings → General**. **Phosphor Lab is the default.**

VoiceCraft is a desktop audio studio. The v2 design uses one token contract, one spacing rhythm and one component language; the theme only swaps colour, typeface and corner radius. The identity comes from dense studio surfaces, recessed wells, mono metadata and a single functional accent per schema.

| Schema | Character | Primary | Surface | Type |
|--------|-----------|---------|---------|------|
| **Phosphor Lab** (default) | Swiss precision, flat hairline geometry, technical grid | signal lime `#9be858` | carbon `#090b0d` | IBM Plex Sans + JetBrains Mono, `0.2rem` radius |
| **Amber Console** | Warm obsidian graphite, tactile wells, top-edge bevels | phosphor amber `#e89b3c` | `#0d0c0b` | Plus Jakarta Sans + JetBrains Mono, `0.45rem` radius |
| **Nocturne Tape** | Midnight broadcast darkroom, luminous coral | coral-vermilion `#ff6b4a` | slate-indigo `#0b0d14` | Plus Jakarta Sans + JetBrains Mono, `0.625rem` radius |
| **Mono Light** | Vercel-flavoured white studio: black action, grey hairlines, no hue | ink `#000000` | paper `#ffffff` | Plus Jakarta Sans + JetBrains Mono, `0.5rem` radius |
| **Paper Light** | GitHub-flavoured daylight: soft grey canvas, ink-blue action | ink blue `#0969da` | paper `#ffffff` | IBM Plex Sans + JetBrains Mono, `0.375rem` radius |
| **Blueprint** | Engineer's drawing: deep navy sheet, cyan ink, white grid | cyan `#4cc9f0` | navy `#071426` | IBM Plex Sans + JetBrains Mono, `0.15rem` radius |
| **Tape Deck** | Reel-to-reel in daylight: warm cream, oxide red, chunky bevels | oxide red `#c1440e` | cream `#f4efe6` | Plus Jakarta Sans + JetBrains Mono, `0.55rem` radius |
| **Moss** | Near-black green, warm off-white, muted sage | sage `#a3c585` | `#0b1210` | IBM Plex Sans + JetBrains Mono, `0.35rem` radius |
| **High Contrast** | Accessibility schema as a printed poster: white sheet in a black frame (sidebar, status bar), signal-yellow selection, hard offset shadows, 3px focus ring | ink `#000000` + yellow `#ffd500` | paper `#ffffff` | Plus Jakarta Sans + JetBrains Mono, `0.1rem` radius |
| **Terminal** | Black glass, phosphor green, all-mono CRT: scanlines, bloom, `>` prompt with caret, reverse-video selection, corner-bracket rows | phosphor `#3dff7a` | `#050805` | JetBrains Mono throughout, `0.05rem` radius |

The interface never hardcodes a schema colour. Every surface, border, accent and track kind reads a semantic token, so every theme is always fully working — including the light ones: they invert the ink ramp, set `color-scheme: light` and drop the `.dark` class so shadcn's light defaults apply.

High Contrast and Terminal also carry theme-scoped rules in the last section of `index.css`. Those rules hook onto `data-slot` attributes (`page-title`, `segmented`, `statusbar`, `track-row`, `peaks`, `voice-avatar`, plus shadcn's own), so keep the attributes when editing those components.

## Stack

- React 19, Vite, Tailwind CSS v4 (`@theme` in `app/src/index.css`)
- shadcn/ui components in `app/src/components/ui/` (config: `app/components.json`, alias `@/` → `app/src/`)
- `lucide-react` for icons; `sonner` for toasts; `cmdk`/`radix-ui` underneath
- Tauri shell; the backend is FastAPI on `127.0.0.1:17610`
- Fonts are bundled woff2 files (`app/src/assets/fonts/`, SIL OFL); no remote assets

## Theme selection

- `app/src/lib/theme.ts` owns the value: `THEMES = ["phosphor", "amber", "nocturne", "mono", "paper", "blueprint", "tape", "moss", "contrast", "terminal"]`, `DEFAULT_THEME = "phosphor"`, storage key `voicecraft.theme`. `LIGHT_THEMES` lists the paper schemas (`mono`, `paper`, `tape`, `contrast`).
- The choice is per device (localStorage), like the interface language. It must work before the backend is up.
- `app/public/theme-init.js` reads the stored value and sets `data-theme` on `<html>` **before first paint**; for `mono` / `paper` it also removes the `dark` class. It is an external file because the Tauri CSP allows same-origin scripts only.
- `main.tsx` calls `initTheme()` before React renders; components subscribe with `useTheme()`.
- `index.html` ships `data-theme="phosphor"` and `class="dark"` as the pre-JS fallback.
- The picker lives in **Settings → General** (`ThemePicker` in `pages/Settings.tsx`) and shows a live colour preview per schema.

## Tokens — shared contract

Every schema defines the same variables in `app/src/index.css`. The shadcn semantic tokens are mapped through `@theme inline`, so utilities such as `bg-card`, `text-muted-foreground` and `border` switch automatically.

| Token | Phosphor Lab | Amber Console | Nocturne Tape |
|-------|--------------|---------------|---------------|
| `background` | `#090b0d` | `#0d0c0b` | `#0b0d14` |
| `foreground` | `#d8dee6` | `#e6e1d9` | `#dfe3ef` |
| `card` | `#101317` | `#141311` | `#121520` |
| `popover` | `#14181d` | `#1a1816` | `#181c2a` |
| `primary` | `#9be858` | `#e89b3c` | `#ff6b4a` |
| `primary-foreground` | `#091104` | `#120d06` | `#140805` |
| `secondary` | `#171b21` | `#1d1b18` | `#1b2030` |
| `muted-foreground` | `#828d9b` | `#968e82` | `#8b93ab` |
| `accent` | `#1d232b` | `#24211d` | `#22283b` |
| `destructive` | `#f05454` | `#e05a4f` | `#f45b69` |
| `border` | `#222831` | `#282420` | `#252b3f` |
| `input` | `#2c3440` | `#342f2a` | `#313952` |
| `ring` | `#9be858` | `#e89b3c` | `#ff6b4a` |
| `radius` | `0.2rem` | `0.45rem` | `0.625rem` |

Each schema also supplies `--sidebar*`, the ink ramp (`--color-ink-950…100`), status colours (`--color-pulse-green`, `--color-warning`, `--color-coral-red`, `--color-signal-teal`, `--color-lavender`), track kinds (`--track-voice/music/sfx/generic`) and elevation (`--surface-well`, `--surface-raised`, `--bevel-top`, `--bevel-well`, `--shadow-popover`, `--shadow-cta`).

**Do not treat `primary` as "success".** Success / ready / installed is `--color-pulse-green` (a green in every schema); `primary` is the action colour and changes per theme. Teal and lavender are track / category accents.

## Tokens — typography

| Role | Spec |
|------|------|
| Body, controls | 13px / 400, `--font-sans` |
| Page title (`PageHeader`) | 14px / 600, `--font-sans`, `vc-heading` |
| Section / eyebrow (`Section`, nav groups, dense metadata) | 10px / 600, uppercase, `--label-tracking`, `vc-micro` |
| Setting label | 13px / 500 |
| Secondary / metadata | 11–12px / 400, `muted-foreground` |
| Technical values, timecodes, paths | `vc-mono`: JetBrains Mono, tabular-nums |
| Script textarea | 13.5px / 400, relaxed leading |

`--font-sans` is **IBM Plex Sans** in Phosphor Lab and **Plus Jakarta Sans** in Amber Console / Nocturne Tape. `--font-display` is an alias of the theme's sans; v2 has no separate display face. Weights stay in the 400–600 band; nothing above 600.

## Tokens — spacing, shape and elevation

Base unit 4px. Radius follows the schema (`0.2rem`, `0.45rem`, `0.625rem`); the Tailwind scale is `xs 0.5×`, `sm 0.75×`, `md 1×`, `lg 1.35×`, `xl 1.8×`.

Surface vocabulary:

- `.vc-panel` — `card` fill + 1px `border`; the standard dense panel.
- `.vc-well` — recessed `surface-well` fill with `--bevel-well`; inputs, script wells, fader troughs.
- `.vc-raised` — `surface-raised` fill with `--bevel-top`; player dock, empty-state tile, selected rows.
- `.vc-popover` — `popover` fill, border and `--shadow-popover`; menus, dialogs, sheets.
- `.vc-cta` — accent glow for the one primary action (`--shadow-cta`); none in Phosphor Lab.

Phosphor Lab is intentionally flat: bevels and CTA glow are `none`. Amber Console and Nocturne Tape use subtle top highlights and inset wells. Pills are reserved for play buttons; status chips are small `rounded-sm` badges.

## App shell

```
┌────────────┬──────────────────────────────────────────────┐
│ VoiceCraft ▣│ Page  one-line hint     [actions] │ ─  ▢  ✕ │  ← top row = title bar (h-12)
├────────────┼──────────────────────────────────────────────┤
│ CREATE     │                                              │
│  Generate  │   page content, full width, scrolls          │
│  Profiles  │   (Generate: form │ results panes;           │
│ AUDIO      │    Settings: categories │ one category;      │
│  Library   │    Editor: tool strip + flush panels)        │
│  Editor    │                                              │
│ SYSTEM     ├──────────────────────────────────────────────┤
│  Models    │ ▶ now playing   0:12 ━━━●━━━━  0:42       ✕  │  ← player dock (in flow)
│  Settings  ├──────────────────────────────────────────────┤
│  Setup     │ ● 2 setup issues       RAM ▬▬  CPU ▬▬  GPU ▬▬ │  ← status bar (h-7)
└────────────┴──────────────────────────────────────────────┘
```

- **Title bar.** On Windows the window is undecorated and the app's top row *is* the title bar; the sidebar header and page bar are drag regions, and `WindowControls` draws native Segoe caption glyphs. macOS/Linux keep native chrome. Outside the shell (boot, setup) `BareTitleBar` is used.
- **Sidebar** (`AppSidebar`, 14rem, collapses to an icon rail): three groups with micro labels; the active item has a 2.5px primary rail and `sidebar-accent` fill. Brand is the outlined `BrandMark` tile. "Engine setup" (Tauri only) sits in System. The footer carries the local-only badge on a well.
- **Page bar** (`PageHeader`): title, optional one-line hint (hidden below `xl`), inline controls, actions. It portals into the top row; content scrolls beneath it.
- **Status bar** (`StatusBar`): engine/backend state left, live RAM/CPU/GPU right, each opening a details popover; `bg-ink-950`.
- **Player dock** (`PlayerDock`): one shared `<audio>` above the status bar, `h-13`, `vc-raised`, circular primary play button with `vc-cta`.
- **Full-bleed views** (`FULL_BLEED`): Generate, Library, Settings, Editor. Others scroll as one column.

## Page patterns

- **`PageHeader`** — title + short hint + actions in the window's top row; a page's primary switch (Generate modes, Library tabs) sits inline right after the title.
- **`Section`** — a micro eyebrow, optional description, then content. No box unless the section is a settings list.
- **Generate** — two panes: a 440px desk (`bg-card/45`, scrolls, pinned format + Generate dock at the bottom) and a `vc-studio-grid` session deck. The voice is a `VoiceAvatar` card that opens a popover list; the model is one card with state dot, size, summary and licence chips.
- **Library** — a segmented tab bar with counts in the header, one compact filter bar (`bg-card/40`, h-7 controls), an optional status chip strip, then flush `divide-y` rows (`h-10`) grouped under sticky `h-8` headers. Details expand inline into a `vc-well` block.
- **Settings** — category rail + one category pane; each category is a pane heading (`text-base` + one-line context) over one `rounded-lg border bg-card` group of `SettingRow`s.
- **Profiles** — raised voice cards: `VoiceAvatar` with a reference-sample play button, name + state badge, mono meta, a state explanation line (re-clone / retry), and Test / Delete on the right.
- **Models** — a storage card and a Hugging Face card side by side, a licence-tier legend, then one card per category holding its engine rows and expandable model rows.
- **Editor** — page bar with a `Projects` switcher, the editable project name, the save state and `Export`; a `h-10` tool strip (media, undo/redo, add track, remove silence, delete clip / range / ripple, insert silence, loudness, inspector); then the timeline: a controls strip (razor, snap, loop, intro/outro, zoom + px/s + total), a sticky ruler row whose left cell is the `TRACKS` bar with `Add marker (M)`, a pinned `172px` track-header column (name + M/S/delete, fader with dB, ducking switch + target), lanes at `88px` per track with clips, markers, loop/range overlays and a diamond-capped playhead. The media bin (`256px`) and inspector (`320px`) dock when the workspace is wide and become drawers below `1020px`.
- **Lists** — `TrackRow` is the session card (square play, kind glyph, meta line, inline waveform, indeterminate bar); Library rows are denser and flush.
- **Badges** — `Badge` is a compact `rounded-sm` chip (10.5px / 500), tones `neutral`, `good`, `warn`, `bad`, `busy`, `teal`, `lavender`; `dot` / `pulse` for live state.
- **Empty states** — centred raised tile (an icon, or the app's waveform) with a dashed outline, a short title and one next step. No dashed page-level box.
- **Forms** — main task inline (Generate script); secondary create/edit flows in a `Sheet`.
- **Confirmations** — `useConfirm()` (AlertDialog); never `window.confirm`.
- **Feedback** — `useToast()` for results, `Notice` for inline advisories (`info`, `warn`, `bad`, `good`, `privacy`).

## Components

shadcn primitives in use: `alert`, `alert-dialog`, `badge`, `button`, `checkbox`, `collapsible`, `command`, `dialog`, `dropdown-menu`, `input`, `label`, `popover`, `progress`, `scroll-area`, `select`, `separator`, `sheet`, `sidebar`, `skeleton`, `slider`, `sonner`, `switch`, `table`, `tabs`, `textarea`, `toggle`, `toggle-group`, `tooltip`.

App-level compositions in `app/src/components/common.tsx`:

| Component | What it is |
|-----------|------------|
| `PageHeader`, `Section`, `SettingRow` | Layout blocks above |
| `Field` | Label (11.5px, `ink-200`) + control + optional mono `meta` + hint |
| `OptionSelect` | shadcn `Select` driven by an `options` array |
| `Segmented` | Recessed rail of buttons on `--surface-well`, active on `secondary`; optional icon and count badge |
| `IconButton` | Ghost icon `Button` with tooltip; `active` uses `--primary-soft` |
| `Badge`, `StatusDot`, `Notice`, `Empty` | Status chip, dot, inline alert (five tones), empty state (takes an `icon`) |

Other shared pieces: `TrackRow`, `VoiceAvatar`, `Voiceprint`, `Dialog`, `Confirm`, `Toaster`, `SystemResources`, `EngineStatus`, `icons.tsx`.

### Buttons

- **Primary** (`variant="default"`): `primary` fill, `primary-foreground` text. One per view — Generate, New profile, Export, Save.
- **Outline / Secondary**: bordered `secondary` fill. **Ghost**: toolbars and row actions. **Destructive**: `destructive` text/border, or the destructive variant inside a confirm.
- Radius comes from `--radius`; play buttons are circular and use the track colour / primary.

### Inputs

`Input`, `Textarea`, `Select` use `secondary` fill + `input` border, primary border on focus. Native range faders use `.vc-slider`: a thin ink rail, foreground thumb with primary ring; Phosphor Lab uses a square lime thumb.

## Do's and Don'ts

### Do
- Use semantic tokens (`bg-card`, `text-muted-foreground`, `border`, `--primary-soft`) in new UI; raw `ink-*` only for timeline internals.
- Check every new surface in **all three themes**; a hardcoded colour breaks the selector.
- Use `PageHeader` + `Section` for every new page, and add it to `NAV_GROUPS`.
- Use `vc-micro` for eyebrows and nav groups, `vc-mono` for technical values.
- Reach for an existing shadcn component before writing a custom control.
- Run confirmations through `useConfirm()` and results through `useToast()`.
- Put new user-visible text in `app/src/i18n/messages/` in all five languages.

### Don't
- Don't hardcode a theme's hex value in a component; use the token.
- Don't use `primary` for success — use `pulse-green`.
- Don't make Phosphor Lab rounded or Amber Console razor-flat; radius and elevation belong to the schema.
- Don't wrap page content in floating cards or put a card inside a card.
- Don't use remote fonts, images or stylesheets; the app must work offline.
- Don't use native `<select>`, `window.confirm` or `window.prompt`.
- Don't use bold weights above 600 or decorative gradients.

## Quick Start

`app/src/index.css` (abridged; Phosphor Lab is the `:root` fallback):

```css
@custom-variant dark (&:is(.dark *));

:root,
[data-theme="phosphor"] {
  --background: #090b0d;
  --foreground: #d8dee6;
  --card: #101317;
  --primary: #9be858;
  --primary-foreground: #091104;
  --secondary: #171b21;
  --muted-foreground: #828d9b;
  --accent: #1d232b;
  --destructive: #f05454;
  --border: #222831;
  --input: #2c3440;
  --ring: #9be858;
  --radius: 0.2rem;
  --font-sans: "IBM Plex Sans", ui-sans-serif, system-ui, sans-serif;
  /* …sidebar, ink ramp, status colours, track kinds, surfaces */
}

[data-theme="amber"] { /* warm graphite + phosphor amber, 0.45rem */ }
[data-theme="nocturne"] { /* midnight slate + coral, 0.625rem */ }

@theme inline {
  --color-background: var(--background);
  --color-primary: var(--primary);
  --color-border: var(--border);
  --radius-md: var(--radius);
  --font-sans: var(--font-sans);
  /* …every semantic token mapped to --color-* */
}

.vc-panel { background: var(--card); border: 1px solid var(--border); }
.vc-well  { background: var(--surface-well); box-shadow: var(--bevel-well); }
.vc-raised{ background: var(--surface-raised); box-shadow: var(--bevel-top); }
.vc-micro { font-size: 10px; font-weight: 600; letter-spacing: var(--label-tracking); text-transform: uppercase; }
```
