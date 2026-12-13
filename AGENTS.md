# Agent notes

## Rust build output (disk usage)

- Use the single default Cargo target dir (`src-tauri/target/`). Do NOT pass `--target-dir`
  or set `CARGO_TARGET_DIR` (e.g. a `target-check/` dir). A second target dir duplicates
  ~7 GB of build artifacts. If `cargo check` waits on the lock held by a running
  `tauri dev`, just wait.
- `src-tauri/target/` is regenerable; `cargo clean` is safe. Do not delete `.venv/` or
  `Cargo.lock` as a space-saving measure.
- `[profile.dev]` in `src-tauri/Cargo.toml` uses `debug = "line-tables-only"` to keep the
  debug build small. Don't revert it without a reason.

## Interface language (i18n)

- All UI text goes through `app/src/i18n` (own tiny layer, no dependency). Never hardcode
  user-visible English in components: add a key to the matching file in
  `app/src/i18n/messages/` with **all five languages** (en, de, es, fr, it). Missing a
  language is a type error. Then call `t("area.key", { param })` from `useT()`
  (components) or `t` (plain TS). Keys are typed, so a typo fails `tsc`.
- Plurals: define `key_one` / `key_other` and call `t("key", { count })`.
- Labels held in constants/tables must store a `MessageKey`, not a string, and be
  translated where rendered; otherwise they won't follow a language switch. Memos that
  build labels need `t` (from `useT()`) in their deps.
- The language is a per-device choice in localStorage (`voicecraft.language`), not a
  backend preference: it must work before the backend is up. Don't move it server-side.
- Not translated on purpose: text produced by the Python backend (model summaries,
  engine errors, catalog notes), prompt examples and placeholders for the music/SFX
  models, product/engine names, and the legally required "Powered by …" credits.
