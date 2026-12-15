//! Dictation into other applications (plans/transcribe.md §4.8).
//!
//! Hold a hotkey anywhere, speak, release: the text is typed where your cursor
//! is. The shell does everything that needs the operating system (the hotkey,
//! the microphone, the floating indicator, typing, the tray). The words come from
//! the Python backend, which the small indicator window talks to over HTTP, so
//! there is no network code in here:
//!
//! ```text
//! key down  -> microphone starts, indicator shows   (dictation:state listening)
//!              indicator: POST /api/dictation/start
//! key up    -> microphone stops                      (dictation:state transcribing)
//!              indicator: POST /api/dictation/finish  -> text
//!              indicator: invoke dictation_deliver(text) -> typed, or the clipboard
//! ```
//!
//! One worker thread handles every event in order, so a quick tap (down and up
//! arriving while the microphone is still opening) can't overtake itself.

use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

use crate::capture;

/// The indicator's window label. The command that types checks it.
pub const INDICATOR: &str = "indicator";

const TRAY: &str = "dictation";

/// A press that is never released (the hook lost it, a lock screen) ends here.
const HOLD_LIMIT: Duration = Duration::from_secs(120);
const TOGGLE_LIMIT: Duration = Duration::from_secs(600);
/// The backend waits up to two minutes for the last sentence; this is a little more.
const DELIVER_LIMIT: Duration = Duration::from_secs(150);
const TYPE_CHUNK: usize = 50;
const TYPE_PAUSE: Duration = Duration::from_millis(10);
/// Pasting: how long the target gets before the old clipboard comes back.
const PASTE_SETTLE: Duration = Duration::from_millis(1000);
/// How long Ctrl, Shift, Alt or Win may still be held before we give up typing.
const KEYS_UP_WAIT: Duration = Duration::from_secs(3);

// ---------------------------------------------------------------------------
// Settings. The backend owns them (settings.json), but the shell needs them
// before any page has loaded, to register the hotkey and decide what closing
// the window does.
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub enabled: bool,
    pub hotkey: String,
    /// Press to start and again to stop, instead of hold to talk.
    pub toggle: bool,
    /// Paste instead of typing.
    pub paste: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            enabled: false,
            hotkey: "Ctrl+Shift+Space".to_string(),
            toggle: false,
            paste: false,
        }
    }
}

fn settings_from(file: &serde_json::Value) -> Settings {
    let preferences = &file["preferences"];
    let defaults = Settings::default();
    Settings {
        enabled: preferences["dictation_enabled"].as_bool().unwrap_or(defaults.enabled),
        hotkey: preferences["dictation_hotkey"]
            .as_str()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or(defaults.hotkey),
        toggle: preferences["dictation_mode"].as_str() == Some("toggle"),
        paste: preferences["dictation_insert"].as_str() == Some("paste"),
    }
}

fn read_settings() -> Settings {
    std::fs::read(capture::data_root().join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .map(|file| settings_from(&file))
        .unwrap_or_default()
}

/// Why a hotkey can't be used, as a code the settings page translates.
fn check_hotkey(hotkey: &str) -> Result<Shortcut, &'static str> {
    const MODIFIERS: [&str; 11] = [
        "ctrl", "control", "shift", "alt", "option", "win", "windows", "super", "meta", "cmd",
        "command",
    ];
    let parts: Vec<String> = hotkey.split('+').map(|p| p.trim().to_lowercase()).collect();
    if parts.iter().any(String::is_empty) {
        return Err("hotkey_invalid");
    }
    let (mods, keys): (Vec<_>, Vec<_>) = parts.iter().partition(|p| MODIFIERS.contains(&p.as_str()));
    let [key] = keys.as_slice() else {
        return Err("hotkey_invalid");
    };
    // Esc is how a running dictation is cancelled.
    if matches!(key.as_str(), "esc" | "escape") {
        return Err("hotkey_invalid");
    }
    let has = |names: &[&str]| mods.iter().any(|m| names.contains(&m.as_str()));
    // Ctrl+Alt is AltGr on German, Italian and other layouts: it types characters.
    if has(&["ctrl", "control"]) && has(&["alt", "option"]) {
        return Err("hotkey_altgr");
    }
    // A bare letter would stop you typing it anywhere; function keys are fine.
    let function_key = key.strip_prefix('f').is_some_and(|n| n.parse::<u8>().is_ok_and(|n| (1..=24).contains(&n)));
    if mods.is_empty() && !function_key {
        return Err("hotkey_needs_modifier");
    }
    // The parser calls the Windows key "Super".
    parts
        .iter()
        .map(|p| if matches!(p.as_str(), "win" | "windows") { "super" } else { p })
        .collect::<Vec<_>>()
        .join("+")
        .parse::<Shortcut>()
        .map_err(|_| "hotkey_invalid")
}

/// Whether a dictation that is running has to end because the settings changed: the
/// key that would stop it is gone, or means something else now.
fn ends_dictation(old: &Settings, new: &Settings, paused: bool) -> bool {
    paused || !new.enabled || old.hotkey != new.hotkey || old.toggle != new.toggle
}

/// What the typing command may be asked to put into another application: one
/// line, no control characters (a newline would press Enter, a tab would move
/// the focus).
fn sanitize(text: &str) -> String {
    text.split_whitespace()
        .map(|word| word.chars().filter(|c| !c.is_control()).collect::<String>())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// `text` in pieces of at most `size` characters, never cutting one in half.
fn chunks(text: &str, size: usize) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut start = 0;
    let mut count = 0;
    for (index, _) in text.char_indices() {
        if count == size {
            pieces.push(&text[start..index]);
            start = index;
            count = 0;
        }
        count += 1;
    }
    if start < text.len() {
        pieces.push(&text[start..]);
    }
    pieces
}

/// Only the indicator window may ask for text to be typed. Tauri lets every
/// window call every app command, so the command checks.
fn may_type(window_label: &str) -> bool {
    window_label == INDICATOR
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct Session {
    id: String,
    /// The window that had the keyboard focus when the key went down.
    target: isize,
    /// Tells this press from the next, for timers that outlive it.
    generation: u64,
    /// Why the microphone stopped before the key did, if it did.
    cut: Option<&'static str>,
}

#[derive(Default)]
enum Phase {
    #[default]
    Idle,
    Listening(Session),
    /// The microphone is off; the indicator is getting the text.
    Waiting(Session),
    Inserting,
}

/// Menu texts. The frontend hands in the translated ones, and again when the
/// language changes: all UI text goes through `app/src/i18n`.
#[derive(Clone, Deserialize)]
pub struct Labels {
    open: String,
    pause: String,
    copy: String,
    quit: String,
    tooltip: String,
}

impl Default for Labels {
    fn default() -> Self {
        Labels {
            open: "Open VoiceCraft".into(),
            pause: "Pause dictation".into(),
            copy: "Copy last dictation".into(),
            quit: "Quit".into(),
            tooltip: "VoiceCraft".into(),
        }
    }
}

#[derive(Default)]
struct State {
    settings: Settings,
    phase: Phase,
    generation: u64,
    /// In memory only: gone when VoiceCraft quits.
    last_text: Option<String>,
    paused: bool,
    hotkey: Option<Shortcut>,
    /// The Esc keys that cancel, while a dictation runs.
    escapes: Vec<Shortcut>,
    /// Why the hotkey isn't active, if it isn't.
    error: Option<String>,
    tray: Option<TrayIcon>,
    pause_item: Option<CheckMenuItem<tauri::Wry>>,
    labels: Labels,
    worker: Option<Sender<Event>>,
}

#[derive(Default)]
pub struct Dictation(Mutex<State>);

enum Event {
    Key(ShortcutState),
    /// Esc, or the settings changed under a running dictation.
    Cancel,
    /// The microphone of this recording ended on its own.
    MicLost { id: String, code: &'static str },
    /// A press that has gone on too long, or a wait that has.
    Timeout(u64),
}

/// What the indicator shows. `phase` is one of listening, transcribing, done,
/// cancelled, error; the page chooses the words.
#[derive(Clone, Serialize)]
struct Notice<'a> {
    phase: &'a str,
    id: Option<&'a str>,
    /// Hold to talk or press twice.
    toggle: bool,
    hotkey: &'a str,
    /// An error code, or what was done with the text.
    code: Option<&'a str>,
}

fn state(app: &AppHandle) -> &Dictation {
    app.state::<Dictation>().inner()
}

fn notify(app: &AppHandle, phase: &str, id: Option<&str>, code: Option<&str>) {
    let (toggle, hotkey) = {
        let guard = state(app).0.lock().unwrap();
        (guard.settings.toggle, guard.settings.hotkey.clone())
    };
    let _ = app.emit_to(INDICATOR, "dictation:state", Notice { phase, id, toggle, hotkey: &hotkey, code });
}

// ---------------------------------------------------------------------------
// The worker: one thread, events in order
// ---------------------------------------------------------------------------

fn send(app: &AppHandle, event: Event) {
    if let Some(worker) = &state(app).0.lock().unwrap().worker {
        let _ = worker.send(event);
    }
}

fn spawn_worker(app: &AppHandle) -> Sender<Event> {
    let (tx, rx) = mpsc::channel::<Event>();
    let app = app.clone();
    std::thread::Builder::new()
        .name("dictation".into())
        .spawn(move || {
            for event in rx {
                match event {
                    Event::Key(ShortcutState::Pressed) => on_press(&app),
                    Event::Key(ShortcutState::Released) => on_release(&app),
                    Event::Cancel => cancel(&app),
                    Event::MicLost { id, code } => on_mic_lost(&app, &id, code),
                    Event::Timeout(generation) => on_timeout(&app, generation),
                }
            }
        })
        .expect("could not start the dictation thread");
    tx
}

fn after(app: &AppHandle, wait: Duration, event: Event) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        send(&app, event);
    });
}

fn on_press(app: &AppHandle) {
    let (toggle, listening) = {
        let guard = state(app).0.lock().unwrap();
        (guard.settings.toggle, matches!(guard.phase, Phase::Listening(_)))
    };
    if listening {
        if toggle {
            finish_listening(app);
        }
    } else {
        begin(app);
    }
}

fn on_release(app: &AppHandle) {
    let toggle = state(app).0.lock().unwrap().settings.toggle;
    if !toggle {
        finish_listening(app);
    }
}

/// Called by the capture when a dictation's microphone is gone (unplugged, disk full).
pub fn mic_lost(app: &AppHandle, id: &str, code: &'static str) {
    send(app, Event::MicLost { id: id.to_string(), code });
}

/// Use what was said until then, as if the key had come up, and say so at the end.
fn on_mic_lost(app: &AppHandle, id: &str, code: &'static str) {
    if let Phase::Listening(session) | Phase::Waiting(session) = &mut state(app).0.lock().unwrap().phase {
        if session.id != id {
            return;
        }
        session.cut = Some(code);
    }
    finish_listening(app);
}

fn on_timeout(app: &AppHandle, generation: u64) {
    let phase = {
        let guard = state(app).0.lock().unwrap();
        match &guard.phase {
            Phase::Listening(s) if s.generation == generation => Some(true),
            Phase::Waiting(s) if s.generation == generation => Some(false),
            _ => None,
        }
    };
    match phase {
        Some(true) => finish_listening(app),
        Some(false) => abort_waiting(app, "timeout"),
        None => {}
    }
}

fn begin(app: &AppHandle) {
    let generation = {
        let mut guard = state(app).0.lock().unwrap();
        if !matches!(guard.phase, Phase::Idle) || !guard.settings.enabled || guard.paused {
            return;
        }
        guard.generation += 1;
        guard.generation
    };
    if capture::is_recording(app) {
        flash(app, "busy");
        return;
    }
    let target = os::foreground();
    let id = match capture::start_dictation(app) {
        Ok(id) => id,
        Err(code) => {
            let code = code.split(':').next().unwrap_or("capture_failed").to_string();
            flash(app, &code);
            return;
        }
    };
    state(app).0.lock().unwrap().phase =
        Phase::Listening(Session { id: id.clone(), target, generation, cut: None });
    // Esc cancels, but only while this runs: it is a global key, so the
    // application in front never gets it meanwhile. While the hotkey is held its
    // modifiers are still down, so Esc is also taken with those where Windows
    // lets us.
    register_escape(app);
    println!("[voicecraft] dictation: listening ({id})");
    show_indicator(app, target);
    notify(app, "listening", Some(&id), None);
    let limit = if state(app).0.lock().unwrap().settings.toggle { TOGGLE_LIMIT } else { HOLD_LIMIT };
    after(app, limit, Event::Timeout(generation));
}

fn register_escape(app: &AppHandle) {
    let mods = state(app).0.lock().unwrap().hotkey.map(|hotkey| hotkey.mods);
    let mut wanted = vec![Shortcut::new(None, Code::Escape)];
    if let Some(mods) = mods.filter(|mods| !mods.is_empty()) {
        wanted.push(Shortcut::new(Some(mods), Code::Escape));
    }
    let mut taken = Vec::new();
    for escape in wanted {
        let handle = app.clone();
        let registered = app.global_shortcut().on_shortcut(escape, move |_, _, event| {
            if event.state == ShortcutState::Pressed {
                send(&handle, Event::Cancel);
            }
        });
        match registered {
            Ok(()) => taken.push(escape),
            // Another program owns it. The system keeps Ctrl+Shift+Esc (the Task
            // Manager) for itself, so with Ctrl+Shift held there is no cancel.
            Err(_) => {}
        }
    }
    state(app).0.lock().unwrap().escapes = taken;
}

fn release_escape(app: &AppHandle) {
    let taken = std::mem::take(&mut state(app).0.lock().unwrap().escapes);
    for escape in taken {
        let _ = app.global_shortcut().unregister(escape);
    }
}

fn finish_listening(app: &AppHandle) {
    let session = {
        let mut guard = state(app).0.lock().unwrap();
        match std::mem::take(&mut guard.phase) {
            Phase::Listening(session) => {
                guard.phase = Phase::Waiting(session.clone());
                session
            }
            other => {
                guard.phase = other;
                return;
            }
        }
    };
    release_escape(app);
    let stopped = capture::stop_dictation(app);
    println!("[voicecraft] dictation: stopped listening (capture stopped: {stopped})");
    notify(app, "transcribing", Some(&session.id), None);
    after(app, DELIVER_LIMIT, Event::Timeout(session.generation));
}

fn cancel(app: &AppHandle) {
    let session = {
        let mut guard = state(app).0.lock().unwrap();
        match std::mem::take(&mut guard.phase) {
            Phase::Listening(session) => session,
            other => {
                guard.phase = other;
                return;
            }
        }
    };
    release_escape(app);
    capture::stop_dictation(app);
    notify(app, "cancelled", Some(&session.id), None);
    hide_later(app, session.generation, Duration::from_millis(900));
}

/// The text will not come: say why, and let go of the key.
fn abort_waiting(app: &AppHandle, code: &str) {
    let session = {
        let mut guard = state(app).0.lock().unwrap();
        match std::mem::take(&mut guard.phase) {
            Phase::Waiting(session) => session,
            other => {
                guard.phase = other;
                return;
            }
        }
    };
    notify(app, "error", Some(&session.id), Some(code));
    hide_later(app, session.generation, Duration::from_millis(3500));
}

/// A refusal before anything started (a note is recording, no microphone, ...).
fn flash(app: &AppHandle, code: &str) {
    let generation = state(app).0.lock().unwrap().generation;
    show_indicator(app, os::foreground());
    notify(app, "error", None, Some(code));
    hide_later(app, generation, Duration::from_millis(3500));
}

/// Hide the indicator after a while, unless a newer dictation has started.
fn hide_later(app: &AppHandle, generation: u64, wait: Duration) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        let idle = {
            let guard = state(&app).0.lock().unwrap();
            guard.generation == generation && matches!(guard.phase, Phase::Idle)
        };
        if idle {
            hide_indicator(&app);
        }
    });
}

// ---------------------------------------------------------------------------
// Commands the indicator window calls
// ---------------------------------------------------------------------------

/// What happened to the text. The indicator translates the code. `complete` is
/// false when the engine broke off before the end.
#[tauri::command(async)]
pub fn dictation_deliver(
    app: AppHandle,
    window: tauri::Window,
    text: String,
    complete: bool,
) -> Result<String, String> {
    if !may_type(window.label()) {
        return Err("forbidden".to_string());
    }
    let session = {
        let mut guard = state(&app).0.lock().unwrap();
        match std::mem::take(&mut guard.phase) {
            Phase::Waiting(session) => {
                guard.phase = Phase::Inserting;
                session
            }
            other => {
                guard.phase = other;
                return Err("not_waiting".to_string());
            }
        }
    };
    let paste = state(&app).0.lock().unwrap().settings.paste;
    let clean = sanitize(&text);
    let began = std::time::Instant::now();
    let outcome = if clean.is_empty() {
        "empty"
    } else {
        state(&app).0.lock().unwrap().last_text = Some(clean.clone());
        match insert(&app, &clean, session.target, paste) {
            "typed" | "pasted" if !complete || session.cut.is_some() => "incomplete",
            outcome => outcome,
        }
    };
    let inserting = began.elapsed();
    state(&app).0.lock().unwrap().phase = Phase::Idle;
    println!("[voicecraft] dictation: {} characters -> {outcome} in {} ms", clean.chars().count(), inserting.as_millis());
    let linger = match (outcome, session.cut) {
        ("empty", Some(code)) => {
            notify(&app, "error", Some(&session.id), Some(code));
            3500
        }
        _ => {
            notify(&app, "done", Some(&session.id), Some(outcome));
            if outcome.starts_with("clipboard") || outcome == "incomplete" { 3500 } else { 1300 }
        }
    };
    hide_later(&app, session.generation, Duration::from_millis(linger));
    Ok(outcome.to_string())
}

/// The indicator couldn't get the text (the backend is away, the model missing).
#[tauri::command(async)]
pub fn dictation_abort(app: AppHandle, window: tauri::Window, code: String) -> Result<(), String> {
    if !may_type(window.label()) {
        return Err("forbidden".to_string());
    }
    let session = {
        let mut guard = state(&app).0.lock().unwrap();
        match &guard.phase {
            Phase::Listening(s) | Phase::Waiting(s) => Some(s.clone()),
            _ => None,
        }
        .inspect(|_| guard.phase = Phase::Idle)
    };
    let Some(session) = session else { return Ok(()) };
    release_escape(&app);
    capture::stop_dictation(&app);
    notify(&app, "error", Some(&session.id), Some(&code));
    hide_later(&app, session.generation, Duration::from_millis(3500));
    Ok(())
}

/// Put `text` where the cursor was. Returns what was done.
fn insert(app: &AppHandle, text: &str, target: isize, paste: bool) -> &'static str {
    let copy = || {
        if app.clipboard().write_text(text.to_string()).is_ok() {
            "clipboard"
        } else {
            "failed"
        }
    };
    if target == 0 {
        return match copy() {
            "clipboard" => "clipboard_switched",
            other => other,
        };
    }
    if os::blocked(target) {
        return match copy() {
            "clipboard" => "clipboard_elevated",
            other => other,
        };
    }
    // The first characters would act as shortcuts while Ctrl or Shift is held.
    if !os::wait_keys_up(KEYS_UP_WAIT) {
        return match copy() {
            "clipboard" => "clipboard_keys",
            other => other,
        };
    }
    if os::foreground() != target {
        println!("[voicecraft] dictation: focus moved from {target:#x} to {:#x}", os::foreground());
        return match copy() {
            "clipboard" => "clipboard_switched",
            other => other,
        };
    }
    let done = if paste { paste_text(app, text) } else { os::type_text(text) };
    match done {
        Ok(()) if paste => "pasted",
        Ok(()) => "typed",
        Err(error) => {
            eprintln!("[voicecraft] dictation could not insert text: {error}");
            // macOS: typing into other applications needs the Accessibility permission.
            let reason = if error == os::NO_PERMISSION { "clipboard_permission" } else { "clipboard_failed" };
            match copy() {
                "clipboard" => reason,
                other => other,
            }
        }
    }
}

/// Ctrl+V with the text on the clipboard, then the old text back.
fn paste_text(app: &AppHandle, text: &str) -> Result<(), String> {
    let clipboard = app.clipboard();
    let previous = clipboard.read_text().ok();
    clipboard.write_text(text.to_string()).map_err(|e| e.to_string())?;
    let sent = os::press_paste();
    std::thread::sleep(PASTE_SETTLE);
    // Only plain text comes back. An image or files on the clipboard are lost.
    match previous {
        Some(old) => {
            let _ = clipboard.write_text(old);
        }
        None => {
            let _ = clipboard.clear();
        }
    }
    sent
}

// ---------------------------------------------------------------------------
// Commands the main window calls
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct Status {
    pub supported: bool,
    pub enabled: bool,
    /// The hotkey is registered and will react.
    pub active: bool,
    pub error: Option<String>,
    pub autostart: bool,
}

#[tauri::command(async)]
pub fn dictation_status(app: AppHandle) -> Status {
    let guard = state(&app).0.lock().unwrap();
    let (enabled, active, error) = (guard.settings.enabled, guard.hotkey.is_some(), guard.error.clone());
    drop(guard);
    Status {
        supported: os::supported().is_ok(),
        enabled,
        active,
        error: os::supported().err().map(str::to_string).or(error),
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
    }
}

/// Read the settings again and make the hotkey, the indicator and the tray match.
#[tauri::command(async)]
pub fn dictation_reload(app: AppHandle) -> Result<(), String> {
    apply(&app)
}

#[tauri::command(async)]
pub fn dictation_labels(app: AppHandle, labels: Labels) -> Result<(), String> {
    state(&app).0.lock().unwrap().labels = labels;
    refresh_tray(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn dictation_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    let manager = app.autolaunch();
    if enabled { manager.enable() } else { manager.disable() }.map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Making the settings real
// ---------------------------------------------------------------------------

/// Set up at start: the worker, then whatever the settings ask for.
pub fn init(app: &AppHandle) {
    let worker = spawn_worker(app);
    state(app).0.lock().unwrap().worker = Some(worker);
    // Once, not with the tray icon: Tauri keeps menu handlers for good, so one per
    // icon would run every choice twice after dictation was off and on again.
    app.on_menu_event(on_menu);
    if let Err(code) = apply(app) {
        eprintln!("[voicecraft] dictation hotkey not active: {code}");
    }
}

/// Bring the hotkey, the indicator window and the tray in line with the
/// settings. Safe to call at any time.
pub fn apply(app: &AppHandle) -> Result<(), String> {
    if let Err(code) = os::supported() {
        return Err(code.to_string());
    }
    let settings = read_settings();
    let (paused, old, ends) = {
        let mut guard = state(app).0.lock().unwrap();
        let ends = ends_dictation(&guard.settings, &settings, guard.paused);
        guard.settings = settings.clone();
        (guard.paused, guard.hotkey.take(), ends)
    };
    if let Some(old) = old {
        let _ = app.global_shortcut().unregister(old);
    }
    if ends {
        // The microphone must not stay on with no key left to stop it. Through the
        // worker, so it also catches a dictation that is just starting.
        send(app, Event::Cancel);
    }

    let mut result = Ok(());
    if settings.enabled && !paused {
        result = check_hotkey(&settings.hotkey).map_err(str::to_string).and_then(|shortcut| {
            let handle = app.clone();
            app.global_shortcut()
                .on_shortcut(shortcut, move |_, _, event| send(&handle, Event::Key(event.state)))
                .map_err(|_| "hotkey_taken".to_string())?;
            state(app).0.lock().unwrap().hotkey = Some(shortcut);
            Ok(())
        });
    }
    state(app).0.lock().unwrap().error = result.clone().err();

    if settings.enabled {
        ensure_indicator(app);
        ensure_tray(app);
    } else {
        remove_indicator(app);
        remove_tray(app);
        let mut guard = state(app).0.lock().unwrap();
        guard.paused = false;
        guard.last_text = None;
    }
    result
}

/// Closing the window hides it while dictation is on, so the hotkey keeps working.
pub fn close_to_tray(app: &AppHandle) -> bool {
    state(app).0.lock().unwrap().tray.is_some() && !capture::note_recording(app)
}

pub fn open_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

// --- the indicator window ---------------------------------------------------

fn ensure_indicator(app: &AppHandle) {
    if app.get_webview_window(INDICATOR).is_some() {
        return;
    }
    // Created now, hidden: a WebView2 window takes too long to build on the
    // first key press.
    let built = WebviewWindowBuilder::new(app, INDICATOR, WebviewUrl::App("indicator.html".into()))
        .title("VoiceCraft dictation")
        .inner_size(300.0, 64.0)
        .decorations(false)
        .shadow(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focusable(false)
        .focused(false)
        .visible(false)
        .build();
    match built {
        // Clicks go through it, so it can never take the focus either.
        Ok(window) => {
            let _ = window.set_ignore_cursor_events(true);
        }
        Err(error) => eprintln!("[voicecraft] could not create the dictation indicator: {error}"),
    }
}

fn remove_indicator(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(INDICATOR) {
        let _ = window.destroy();
    }
}

fn indicator(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(INDICATOR)
}

/// Shown without taking the focus (each system does that its own way), at the
/// bottom centre of the screen the key was pressed on.
fn show_indicator(app: &AppHandle, near: isize) {
    if let Some(window) = indicator(app) {
        os::show(app, &window, near);
    }
}

fn hide_indicator(app: &AppHandle) {
    if let Some(window) = indicator(app) {
        os::hide(&window);
    }
}

/// Put the indicator at the bottom centre of the work area of the monitor under
/// the mouse pointer, else the primary one. Where `os` has no better idea.
#[cfg(unix)]
fn place(app: &AppHandle, window: &WebviewWindow) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|at| app.monitor_from_point(at.x, at.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let (Some(monitor), Ok(size)) = (monitor, window.outer_size()) else { return };
    let area = monitor.work_area();
    let x = area.position.x + (area.size.width as i32 - size.width as i32) / 2;
    let y = area.position.y + area.size.height as i32 - size.height as i32 - (36.0 * monitor.scale_factor()) as i32;
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
}

// --- the tray -----------------------------------------------------------------

fn menu(app: &AppHandle) -> tauri::Result<(Menu<tauri::Wry>, CheckMenuItem<tauri::Wry>)> {
    let (labels, paused) = {
        let guard = state(app).0.lock().unwrap();
        (guard.labels.clone(), guard.paused)
    };
    let pause = CheckMenuItem::with_id(app, "dictation-pause", &labels.pause, true, paused, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "dictation-open", &labels.open, true, None::<&str>)?,
            &pause,
            &MenuItem::with_id(app, "dictation-copy", &labels.copy, true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "dictation-quit", &labels.quit, true, None::<&str>)?,
        ],
    )?;
    Ok((menu, pause))
}

fn on_menu(app: &AppHandle, event: tauri::menu::MenuEvent) {
    match event.id.as_ref() {
        "dictation-open" => open_main(app),
        "dictation-pause" => toggle_pause(app),
        "dictation-copy" => {
            let text = state(app).0.lock().unwrap().last_text.clone();
            if let Some(text) = text {
                let _ = app.clipboard().write_text(text);
            }
        }
        "dictation-quit" => app.exit(0),
        _ => {}
    }
}

fn ensure_tray(app: &AppHandle) {
    if state(app).0.lock().unwrap().tray.is_some() {
        return;
    }
    let Ok((menu, pause)) = menu(app) else { return };
    let tooltip = state(app).0.lock().unwrap().labels.tooltip.clone();
    let mut builder = TrayIconBuilder::with_id(TRAY)
        .menu(&menu)
        .tooltip(tooltip)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                open_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    match builder.build(app) {
        Ok(tray) => {
            let mut guard = state(app).0.lock().unwrap();
            guard.tray = Some(tray);
            guard.pause_item = Some(pause);
        }
        Err(error) => eprintln!("[voicecraft] could not create the tray icon: {error}"),
    }
}

fn remove_tray(app: &AppHandle) {
    let tray = {
        let mut guard = state(app).0.lock().unwrap();
        guard.pause_item = None;
        guard.tray.take()
    };
    if let Some(tray) = tray {
        let _ = tray.set_visible(false);
        // Tauri holds a reference of its own.
        let _ = app.remove_tray_by_id(TRAY);
    }
}

fn refresh_tray(app: &AppHandle) {
    let tray = state(app).0.lock().unwrap().tray.clone();
    let Some(tray) = tray else { return };
    if let Ok((menu, pause)) = menu(app) {
        let _ = tray.set_menu(Some(menu));
        let mut guard = state(app).0.lock().unwrap();
        let _ = tray.set_tooltip(Some(guard.labels.tooltip.clone()));
        guard.pause_item = Some(pause);
    }
}

/// "Pause dictation": the hotkey is let go, so other programs can have the keys.
fn toggle_pause(app: &AppHandle) {
    {
        let mut guard = state(app).0.lock().unwrap();
        guard.paused = !guard.paused;
    }
    let _ = apply(app);
    // The check mark follows what the menu item itself just did, but a pause
    // that was refused (the settings changed meanwhile) must not show as set.
    let paused = state(app).0.lock().unwrap().paused;
    if let Some(item) = &state(app).0.lock().unwrap().pause_item {
        let _ = item.set_checked(paused);
    }
}

// ---------------------------------------------------------------------------
// The operating system
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod os {
    use std::time::{Duration, Instant};

    use enigo::{Direction, Enigo, Key, Keyboard, Settings};
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, SetWindowPos, ShowWindow, HWND_TOPMOST,
        SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE,
    };

    use super::{chunks, TYPE_CHUNK, TYPE_PAUSE};

    pub const NO_PERMISSION: &str = "permission";

    pub fn supported() -> Result<(), &'static str> {
        Ok(())
    }

    pub fn foreground() -> isize {
        unsafe { GetForegroundWindow() as isize }
    }

    /// Whether Windows would drop typed input for this window: it runs with
    /// more rights than we do (or we can't tell, which comes to the same).
    pub fn blocked(target: isize) -> bool {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(target as HWND, &mut pid) };
        if pid == 0 {
            return true;
        }
        match (elevated(pid), elevated(std::process::id())) {
            (Some(theirs), Some(ours)) => theirs && !ours,
            _ => true,
        }
    }

    fn elevated(pid: u32) -> Option<bool> {
        unsafe {
            let process = if pid == std::process::id() {
                GetCurrentProcess()
            } else {
                OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
            };
            if process.is_null() {
                return None;
            }
            let mut token = std::ptr::null_mut();
            let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
            if pid != std::process::id() {
                CloseHandle(process);
            }
            if opened == 0 {
                return None;
            }
            let mut info = TOKEN_ELEVATION { TokenIsElevated: 0 };
            let mut size = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                &mut info as *mut _ as *mut _,
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut size,
            );
            CloseHandle(token);
            (ok != 0).then_some(info.TokenIsElevated != 0)
        }
    }

    fn modifiers_down() -> bool {
        [VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
            .iter()
            .any(|&key| unsafe { GetAsyncKeyState(key as i32) } as u16 & 0x8000 != 0)
    }

    /// Wait for Ctrl, Shift, Alt and Win to be let go. False if they never are.
    pub fn wait_keys_up(limit: Duration) -> bool {
        let start = Instant::now();
        while modifiers_down() {
            if start.elapsed() > limit {
                return false;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        true
    }

    /// Show at the bottom centre of the screen `near` is on, above everything,
    /// without activating it (which would take the keyboard focus from the
    /// application that is about to receive the text).
    pub fn show(_app: &tauri::AppHandle, window: &tauri::WebviewWindow, near: isize) {
        let Ok(handle) = window.hwnd() else { return };
        let hwnd = handle.0 as isize;
        let size = window.outer_size().map(|s| (s.width as i32, s.height as i32)).unwrap_or((300, 64));
        unsafe {
            let mut area = RECT { left: 0, top: 0, right: 1920, bottom: 1080 };
            let monitor = MonitorFromWindow(
                if near != 0 { near as HWND } else { hwnd as HWND },
                MONITOR_DEFAULTTONEAREST,
            );
            let mut info: MONITORINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(monitor, &mut info) != 0 {
                area = info.rcWork;
            }
            let x = area.left + (area.right - area.left - size.0) / 2;
            let y = area.bottom - size.1 - 36;
            SetWindowPos(
                hwnd as HWND,
                HWND_TOPMOST,
                x,
                y,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOSIZE | SWP_SHOWWINDOW,
            );
        }
    }

    pub fn hide(window: &tauri::WebviewWindow) {
        if let Ok(handle) = window.hwnd() {
            unsafe { ShowWindow(handle.0 as HWND, SW_HIDE) };
        }
    }

    fn new_enigo() -> Result<Enigo, String> {
        Enigo::new(&Settings::default()).map_err(|e| e.to_string())
    }

    /// Type as characters (not key presses), a few at a time so a slow
    /// application doesn't drop any.
    pub fn type_text(text: &str) -> Result<(), String> {
        let mut enigo = new_enigo()?;
        let pieces = chunks(text, TYPE_CHUNK);
        for (index, piece) in pieces.iter().enumerate() {
            enigo.text(piece).map_err(|e| e.to_string())?;
            if index + 1 < pieces.len() {
                std::thread::sleep(TYPE_PAUSE);
            }
        }
        Ok(())
    }

    /// Ctrl+V by key code, so it works on any keyboard layout.
    pub fn press_paste() -> Result<(), String> {
        const VK_V: u32 = 0x56;
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
        let clicked = enigo.key(Key::Other(VK_V), Direction::Click);
        let released = enigo.key(Key::Control, Direction::Release);
        clicked.and(released).map_err(|e| e.to_string())
    }
}

#[cfg(unix)]
mod os {
    use std::time::{Duration, Instant};

    use enigo::{Direction, Enigo, Key, Keyboard, Settings};

    use super::{chunks, TYPE_CHUNK, TYPE_PAUSE};

    pub const NO_PERMISSION: &str = "permission";

    /// Whether another program may be typed into: on macOS once the user has allowed
    /// it under Accessibility (asked for on the first use); on Linux only under X11,
    /// since Wayland lets no program grab keys or type for another.
    pub fn supported() -> Result<(), &'static str> {
        #[cfg(target_os = "linux")]
        if std::env::var("XDG_SESSION_TYPE").is_ok_and(|kind| kind.eq_ignore_ascii_case("wayland"))
            || std::env::var_os("DISPLAY").is_none()
        {
            return Err("wayland");
        }
        Ok(())
    }

    fn new_enigo() -> Result<Enigo, String> {
        Enigo::new(&Settings::default()).map_err(|error| {
            let text = error.to_string();
            if text.to_lowercase().contains("permission") { NO_PERMISSION.to_string() } else { text }
        })
    }

    /// Type as characters (not key presses), a few at a time so a slow
    /// application doesn't drop any.
    pub fn type_text(text: &str) -> Result<(), String> {
        let mut enigo = new_enigo()?;
        let pieces = chunks(text, TYPE_CHUNK);
        for (index, piece) in pieces.iter().enumerate() {
            enigo.text(piece).map_err(|e| e.to_string())?;
            if index + 1 < pieces.len() {
                std::thread::sleep(TYPE_PAUSE);
            }
        }
        Ok(())
    }

    /// Cmd+V on macOS, Ctrl+V elsewhere, by key code so it works on any layout.
    pub fn press_paste() -> Result<(), String> {
        #[cfg(target_os = "macos")]
        let (modifier, v) = (Key::Meta, 9); // kVK_ANSI_V
        #[cfg(not(target_os = "macos"))]
        let (modifier, v) = (Key::Control, 0x2f); // evdev KEY_V + 8
        let mut enigo = new_enigo()?;
        enigo.key(modifier, Direction::Press).map_err(|e| e.to_string())?;
        let clicked = enigo.raw(v, Direction::Click);
        let released = enigo.key(modifier, Direction::Release);
        clicked.and(released).map_err(|e| e.to_string())
    }

    /// Wait for Ctrl, Shift, Alt and Cmd/Super to be let go. False if they never are.
    pub fn wait_keys_up(limit: Duration) -> bool {
        let start = Instant::now();
        while modifiers_down() {
            if start.elapsed() > limit {
                return false;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        true
    }

    /// Nothing to ask here: neither system runs a program with more rights than
    /// another in a way that blocks typed input.
    pub fn blocked(_target: isize) -> bool {
        false
    }

    /// The indicator has no hole to look through on these systems, so it is
    /// placed by Tauri and shown by the window system.
    pub fn show(app: &tauri::AppHandle, window: &tauri::WebviewWindow, _near: isize) {
        super::place(app, window);
        #[cfg(target_os = "macos")]
        order_front(window);
        #[cfg(not(target_os = "macos"))]
        let _ = window.show();
    }

    pub fn hide(window: &tauri::WebviewWindow) {
        let _ = window.hide();
    }

    /// `makeKeyAndOrderFront` would take the keyboard; this only brings the
    /// window to the front. The window can't become key (`focusable(false)`).
    #[cfg(target_os = "macos")]
    fn order_front(window: &tauri::WebviewWindow) {
        use objc2_app_kit::NSWindow;
        let handle = window.clone();
        let _ = window.run_on_main_thread(move || {
            let Ok(pointer) = handle.ns_window() else { return };
            // SAFETY: Tauri hands out the window's own NSWindow, and this runs on the main thread.
            let window = unsafe { &*(pointer as *const NSWindow) };
            window.orderFrontRegardless();
        });
    }

    // --- which window is in front, and which keys are down ---------------------

    /// The application in front, as its process id. Not the window: the keyboard
    /// goes to whatever has the focus inside it, as on Windows.
    #[cfg(target_os = "macos")]
    pub fn foreground() -> isize {
        use objc2_app_kit::NSWorkspace;
        NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .map_or(0, |app| app.processIdentifier() as isize)
    }

    #[cfg(target_os = "macos")]
    fn modifiers_down() -> bool {
        use objc2_core_graphics::{CGEventFlags, CGEventSource, CGEventSourceStateID};
        let held = CGEventSource::flags_state(CGEventSourceStateID::CombinedSessionState);
        held.intersects(
            CGEventFlags::MaskShift
                | CGEventFlags::MaskControl
                | CGEventFlags::MaskAlternate
                | CGEventFlags::MaskCommand,
        )
    }

    /// The window the window manager calls active (`_NET_ACTIVE_WINDOW`).
    #[cfg(target_os = "linux")]
    pub fn foreground() -> isize {
        use x11rb::connection::Connection;
        use x11rb::protocol::xproto::{AtomEnum, ConnectionExt};

        let Ok((connection, screen)) = x11rb::connect(None) else { return 0 };
        let root = connection.setup().roots[screen].root;
        let atom = connection
            .intern_atom(false, b"_NET_ACTIVE_WINDOW")
            .ok()
            .and_then(|cookie| cookie.reply().ok())
            .map(|reply| reply.atom);
        let Some(atom) = atom else { return 0 };
        connection
            .get_property(false, root, atom, AtomEnum::WINDOW, 0, 1)
            .ok()
            .and_then(|cookie| cookie.reply().ok())
            .and_then(|reply| reply.value32().and_then(|mut ids| ids.next()))
            .map_or(0, |id| id as isize)
    }

    #[cfg(target_os = "linux")]
    fn modifiers_down() -> bool {
        use x11rb::connection::Connection;
        use x11rb::protocol::xproto::{ConnectionExt, KeyButMask};

        let Ok((connection, screen)) = x11rb::connect(None) else { return false };
        let root = connection.setup().roots[screen].root;
        let Some(pointer) = connection.query_pointer(root).ok().and_then(|cookie| cookie.reply().ok()) else {
            return false;
        };
        pointer.mask.intersects(
            KeyButMask::SHIFT | KeyButMask::CONTROL | KeyButMask::MOD1 | KeyButMask::MOD4,
        )
    }
}

#[cfg(not(any(windows, unix)))]
mod os {
    use std::time::Duration;

    pub const NO_PERMISSION: &str = "permission";
    pub fn supported() -> Result<(), &'static str> {
        Err("unsupported")
    }
    pub fn foreground() -> isize {
        0
    }
    pub fn blocked(_target: isize) -> bool {
        true
    }
    pub fn wait_keys_up(_limit: Duration) -> bool {
        true
    }
    pub fn show(_app: &tauri::AppHandle, _window: &tauri::WebviewWindow, _near: isize) {}
    pub fn hide(_window: &tauri::WebviewWindow) {}
    pub fn type_text(_text: &str) -> Result<(), String> {
        Err("unsupported".to_string())
    }
    pub fn press_paste() -> Result<(), String> {
        Err("unsupported".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_come_from_the_preferences() {
        let none = settings_from(&serde_json::json!({}));
        assert_eq!(none, Settings::default());
        assert!(!none.enabled);

        let set = settings_from(&serde_json::json!({ "preferences": {
            "dictation_enabled": true, "dictation_hotkey": " F9 ",
            "dictation_mode": "toggle", "dictation_insert": "paste",
            "default_language": "de",
        }}));
        assert_eq!(
            set,
            Settings { enabled: true, hotkey: "F9".into(), toggle: true, paste: true }
        );
        // Something odd falls back instead of failing.
        let odd = settings_from(&serde_json::json!({ "preferences": {
            "dictation_enabled": "yes", "dictation_hotkey": "", "dictation_mode": 3 }}));
        assert_eq!(odd, Settings::default());
    }

    #[test]
    fn hotkeys_are_checked() {
        assert!(check_hotkey("Ctrl+Shift+Space").is_ok());
        assert!(check_hotkey("ctrl + shift + d").is_ok());
        assert!(check_hotkey("Alt+F8").is_ok());
        assert!(check_hotkey("F9").is_ok());
        assert!(check_hotkey("Ctrl+Win+H").is_ok());
        // Ctrl+Alt is AltGr on many keyboards.
        assert_eq!(check_hotkey("Ctrl+Alt+D").unwrap_err(), "hotkey_altgr");
        // Esc cancels a dictation.
        assert_eq!(check_hotkey("Ctrl+Escape").unwrap_err(), "hotkey_invalid");
        // A bare letter would stop you typing it.
        assert_eq!(check_hotkey("D").unwrap_err(), "hotkey_needs_modifier");
        assert_eq!(check_hotkey("Space").unwrap_err(), "hotkey_needs_modifier");
        // A modifier alone can't be registered.
        assert_eq!(check_hotkey("Ctrl+Shift").unwrap_err(), "hotkey_invalid");
        assert_eq!(check_hotkey("").unwrap_err(), "hotkey_invalid");
        assert_eq!(check_hotkey("Ctrl++D").unwrap_err(), "hotkey_invalid");
        assert_eq!(check_hotkey("Ctrl+A+B").unwrap_err(), "hotkey_invalid");
        assert_eq!(check_hotkey("Ctrl+Banana").unwrap_err(), "hotkey_invalid");
    }

    #[test]
    fn text_never_carries_a_control_character() {
        assert_eq!(sanitize("Guten Tag.\nWie geht's?\r\n"), "Guten Tag. Wie geht's?");
        assert_eq!(sanitize("a\tb\u{7}c  d"), "a bc d");
        assert_eq!(sanitize("one\u{2028}two\u{a0}three"), "one two three");
        assert_eq!(sanitize("\u{1b}[31mred"), "[31mred");
        assert_eq!(sanitize("  \n\t "), "");
        assert_eq!(sanitize("Über ça va, è così — 日本語 😀"), "Über ça va, è così — 日本語 😀");
        // Enter is never part of it.
        assert!(!sanitize("x\ny\r").contains(['\n', '\r', '\t']));
    }

    #[test]
    fn long_text_is_cut_into_whole_characters() {
        assert!(chunks("", 50).is_empty());
        assert_eq!(chunks("abc", 50), ["abc"]);
        assert_eq!(chunks("abcdef", 3), ["abc", "def"]);
        assert_eq!(chunks("abcdefg", 3), ["abc", "def", "g"]);
        let text = "äöü😀日本語".repeat(40);
        let pieces = chunks(&text, 50);
        assert_eq!(pieces.concat(), text);
        assert!(pieces.iter().all(|p| p.chars().count() <= 50));
        assert_eq!(pieces.len(), text.chars().count().div_ceil(50));
    }

    #[test]
    fn a_dictation_ends_with_the_key_that_would_stop_it() {
        let on = Settings { enabled: true, ..Settings::default() };
        assert!(!ends_dictation(&on, &on, false));
        assert!(!ends_dictation(&on, &Settings { paste: true, ..on.clone() }, false));
        assert!(ends_dictation(&on, &on, true));
        assert!(ends_dictation(&on, &Settings { enabled: false, ..on.clone() }, false));
        assert!(ends_dictation(&on, &Settings { hotkey: "F9".into(), ..on.clone() }, false));
        assert!(ends_dictation(&on, &Settings { toggle: true, ..on.clone() }, false));
    }

    #[test]
    fn only_the_indicator_may_type() {
        assert!(may_type(INDICATOR));
        assert!(!may_type("main"));
        assert!(!may_type(""));
        assert!(!may_type("indicator2"));
    }
}
