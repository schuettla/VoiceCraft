import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import { t } from "@/i18n";

/** False when the UI is opened in a plain browser (`npm run app:dev`). */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Whether the app draws its own title bar. On Windows the window is undecorated
 * (`tauri.windows.conf.json`), so the app's top row is the title bar and carries
 * the minimise / maximise / close buttons. macOS and Linux keep native chrome.
 */
export function customTitleBar(): boolean {
  return isTauri() && /Windows/i.test(navigator.userAgent);
}

export interface SetupStatus {
  ready: boolean;
  python_version: string | null;
  runtime_python: string | null;
  torch: string | null;
  engines: boolean;
  model_downloaded: boolean;
  ffmpeg: string | null;
  gpu: string | null;
  data_dir: string;
  platform: string;
  /** The installed runtime is older than this app needs; setup rebuilds it. */
  needs_runtime_update: boolean;
}

export interface SetupStep {
  step: "python" | "runtime" | "ffmpeg" | "torch" | "engines" | "model";
  state: "running" | "done" | "failed" | "skipped";
  detail: string | null;
}

/** Progress of a music / SFX engine install or uninstall (`engine:state`). */
export interface EngineState {
  engine: string;
  action: "install" | "uninstall";
  /** "done" arrives after the backend has been started again. */
  state: "running" | "done" | "failed";
  detail: string | null;
}

/** A recording device (the shell's `capture.rs`). */
export interface AudioSource {
  id: string;
  name: string;
  default: boolean;
}

/** What a recording hears: the microphone, what the computer plays, or both. */
export type RecordSource = "mic" | "system" | "both";

/** A running recording, or the level meter before one (`id` is null). */
export interface CaptureStatus {
  id: string | null;
  source: RecordSource;
  paused: boolean;
  /** Length recorded so far, pauses excluded. */
  seconds: number;
  /** Peak since the last report, 0..1, of the loudest channel. */
  level: number;
  mic_level: number;
  system_level: number;
  device: string;
  live_text: boolean;
}

/** `capture:error`: a recording (or the meter) ended on its own. `capture:notice`
 * has the same shape: one channel was lost but the recording goes on. */
export interface CaptureError {
  id: string | null;
  code: string;
}

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error(t("tauri.desktopOnly"));
  return tauriInvoke<T>(command, args);
}

export async function listen<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const unlisten = await tauriListen<T>(event, (e) => handler(e.payload));
  return unlisten;
}

export const setupApi = {
  status: () => invoke<SetupStatus>("setup_status"),
  install: (forceCpu: boolean) => invoke<void>("setup_install", { forceCpu }),
  /** Install a music / SFX engine's Python packages. Stops and restarts the backend. */
  installEngine: (name: string) => invoke<void>("engine_install", { name }),
  /** Remove an engine's packages (weights are deleted from the Models list). */
  uninstallEngine: (name: string) => invoke<void>("engine_uninstall", { name }),
  startBackend: () => invoke<void>("backend_start"),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  /** Open an https link in the default browser (the shell has no opener plugin). */
  openUrl: (url: string) => invoke<void>("open_url", { url }),
};

/** Recording, which the shell does itself; the backend only reads the file. */
export const captureApi = {
  /** `inputs` are microphones; `outputs` are the devices whose sound can be recorded. */
  sources: () =>
    invoke<{ inputs: AudioSource[]; outputs: AudioSource[]; system_note: string | null; free_bytes: number | null }>(
      "audio_sources",
    ),
  status: () => invoke<CaptureStatus | null>("capture_status"),
  /** A device left null is the default one, followed if it changes. */
  start: (
    source: RecordSource,
    micDevice: string | null,
    systemDevice: string | null,
    liveText: boolean,
  ) => invoke<CaptureStatus>("capture_start", { source, micDevice, systemDevice, liveText }),
  pause: () => invoke<void>("capture_pause"),
  resume: () => invoke<void>("capture_resume"),
  stop: () => invoke<CaptureStatus | null>("capture_stop"),
  monitor: (source: RecordSource, micDevice: string | null, systemDevice: string | null) =>
    invoke<void>("capture_monitor", { source, micDevice, systemDevice }),
  monitorStop: () => invoke<void>("capture_monitor_stop"),
  openMicSettings: () => invoke<void>("open_mic_settings"),
};

/** What the shell says about hotkey dictation (`dictation.rs`). */
export interface DictationStatus {
  /** False where the system can't do it (Wayland): `error` says why. */
  supported: boolean;
  enabled: boolean;
  /** The hotkey is registered and reacts. */
  active: boolean;
  /** Why it isn't: a code the settings page translates. */
  error: string | null;
  /** Starts when the user logs in (into the tray). */
  autostart: boolean;
}

/** Menu texts for the tray icon, already translated. */
export interface DictationLabels {
  open: string;
  pause: string;
  copy: string;
  quit: string;
  tooltip: string;
}

export const dictationApi = {
  status: () => invoke<DictationStatus>("dictation_status"),
  /** Read the saved settings again: registers the hotkey, shows or removes the tray. Rejects with a code. */
  reload: () => invoke<void>("dictation_reload"),
  labels: (labels: DictationLabels) => invoke<void>("dictation_labels", { labels }),
  autostart: (enabled: boolean) => invoke<void>("dictation_autostart", { enabled }),
};

/** Open a link outside the app: the system browser in the desktop shell, a new
 * tab in a plain browser. Falls back to doing nothing visible only if both fail. */
export async function openExternal(url: string): Promise<void> {
  if (isTauri()) {
    await setupApi.openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
