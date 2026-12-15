/**
 * The running recording, held for the whole app so it carries on while the user
 * moves between views.
 *
 * The desktop shell records and writes the file; the backend follows that file.
 * This is what connects them: it tells the backend about a recording (again and
 * again, so a restarted backend picks it up) and when it has ended.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, ApiError } from "../../lib/api";
import {
  captureApi,
  isTauri,
  listen,
  type CaptureError,
  type CaptureStatus,
  type RecordSource,
} from "../../lib/tauri";
import { useConfirm } from "../Confirm";
import { useToast } from "../Toaster";
import { useT, type MessageKey } from "@/i18n";

const FOLLOW_EVERY_MS = 3000;
/** This long without a single non-zero sample means the input delivers nothing. */
const SILENT_AFTER_MS = 3000;

export interface Levels {
  seconds: number;
  /** The microphone and what the computer plays, 0..1 (0 for a channel not recorded). */
  mic: number;
  system: number;
  /** The microphone has delivered nothing at all for a while: muted, or blocked by
   * the system. Silence on the system channel is normal, so it is never reported. */
  silent: boolean;
}

const QUIET: Levels = { seconds: 0, mic: 0, system: 0, silent: false };

interface Recorder {
  /** False in a plain browser, which can't record. */
  available: boolean;
  /** The recording in progress. */
  activeId: string | null;
  paused: boolean;
  liveText: boolean;
  source: RecordSource;
  device: string;
  /** Stopped, and not yet taken over by the backend. */
  finishing: ReadonlySet<string>;
  /** Changes whenever a recording starts or ends, so lists know to reload. */
  revision: number;
  /** Resolves to the new transcript's id. Rejects with a translated reason. */
  start: (
    source: RecordSource,
    micDevice: string | null,
    systemDevice: string | null,
    liveText: boolean,
  ) => Promise<string>;
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

const RecorderContext = createContext<Recorder | null>(null);
// Changes ten times a second, so it is kept apart from the rest.
const LevelContext = createContext<Levels>(QUIET);

export function useRecorder(): Recorder {
  const recorder = useContext(RecorderContext);
  if (!recorder) throw new Error("useRecorder outside RecorderProvider");
  return recorder;
}

export function useLevels(): Levels {
  return useContext(LevelContext);
}

/** The reason codes `capture.rs` answers with. */
const ERRORS: Record<string, MessageKey> = {
  no_device: "transcribe.record.error.no_device",
  no_system_device: "transcribe.record.error.no_system_device",
  mic_lost: "transcribe.record.error.mic_lost",
  system_lost: "transcribe.record.error.system_lost",
  mic_blocked: "transcribe.record.error.mic_blocked",
  device_busy: "transcribe.record.error.device_busy",
  device_lost: "transcribe.record.error.device_lost",
  disk_full: "transcribe.record.error.disk_full",
  write_failed: "transcribe.record.error.write_failed",
  unsupported: "transcribe.record.error.unsupported",
  system_macos: "transcribe.record.error.system_macos",
  system_no_server: "transcribe.record.error.system_no_server",
  system_combined: "transcribe.record.error.system_combined",
};

export function useCaptureError(): (error: unknown) => string {
  const t = useT();
  return useCallback(
    (error: unknown) => {
      const text = error instanceof Error ? error.message : String(error);
      const code = text.split(":")[0];
      return ERRORS[code] ? t(ERRORS[code]) : t("transcribe.record.error.other", { detail: text });
    },
    [t],
  );
}

/** Whether a report carries a microphone. */
export const hasMic = (source: RecordSource) => source !== "system";

/** Watches the microphone's level and says when it has been empty for too long. */
export function silenceDetector() {
  let heardAt = Date.now();
  return (status: CaptureStatus): boolean => {
    if (!hasMic(status.source)) return false;
    if (status.paused || status.mic_level > 0.0001) heardAt = Date.now();
    return Date.now() - heardAt > SILENT_AFTER_MS;
  };
}

export function RecorderProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const describe = useCaptureError();
  const available = isTauri();

  const [status, setStatus] = useState<CaptureStatus | null>(null);
  const [levels, setLevels] = useState<Levels>(QUIET);
  const [finishing, setFinishing] = useState<ReadonlySet<string>>(new Set());
  const [revision, setRevision] = useState(0);
  const activeId = status?.id ?? null;

  // Level reports can still arrive after Stop; these must not revive anything.
  const ended = useRef(new Set<string>());
  const titles = useRef(new Map<string, string>());
  const sources = useRef(new Map<string, RecordSource>());
  const silence = useRef(silenceDetector());

  const titleFor = useCallback(
    (id: string) => {
      let title = titles.current.get(id);
      if (!title) {
        const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const source = sources.current.get(id) ?? "mic";
        title = t(
          source === "both"
            ? "transcribe.record.title.both"
            : source === "system"
              ? "transcribe.record.title.system"
              : "transcribe.record.title",
          { time },
        );
        titles.current.set(id, title);
      }
      return title;
    },
    [t],
  );
  const follow = useCallback(
    (id: string) => api.followRecording(id, titleFor(id)),
    [titleFor],
  );

  /** Tell the backend the recording is over, however long it takes to reach it. */
  const finish = useCallback(
    async (id: string) => {
      if (ended.current.has(id)) return;
      ended.current.add(id);
      setStatus((now) => (now?.id === id ? null : now));
      setFinishing((now) => new Set(now).add(id));
      setRevision((n) => n + 1);
      for (;;) {
        try {
          await follow(id); // in case the backend never heard of it
          await api.finishRecording(id);
          break;
        } catch (error) {
          // Unreachable: try again. Anything else (it was deleted) is final.
          if (!(error instanceof ApiError && error.status === 0)) break;
          await new Promise((resolve) => setTimeout(resolve, FOLLOW_EVERY_MS));
        }
      }
      setFinishing((now) => {
        const next = new Set(now);
        next.delete(id);
        return next;
      });
      setRevision((n) => n + 1);
    },
    [follow],
  );

  // Pick up a recording that is already running (the window was reloaded), and
  // listen to the shell.
  useEffect(() => {
    if (!available) return;
    let alive = true;
    const unlisten: (() => void)[] = [];
    const keep = (off: () => void) => (alive ? unlisten.push(off) : off());

    void captureApi
      .status()
      .then((now) => {
        if (!alive || !now) return;
        if (now.id) sources.current.set(now.id, now.source);
        setStatus(now);
      })
      .catch(() => undefined);
    void listen<CaptureStatus>("capture:level", (next) => {
      if (!next.id || ended.current.has(next.id)) return; // the dialog's level meter
      setStatus((now) =>
        now && now.id === next.id && now.paused === next.paused ? now : next,
      );
      setLevels({
        seconds: next.seconds,
        mic: next.mic_level,
        system: next.system_level,
        silent: silence.current(next),
      });
    }).then(keep);
    // One channel dropped out (an unplugged headset); the other goes on.
    void listen<CaptureError>("capture:notice", ({ id, code }) => {
      if (id) toast(describe(code), "error");
    }).then(keep);
    void listen<CaptureError>("capture:error", ({ id, code }) => {
      if (!id) return;
      toast(describe(code), "error");
      void finish(id);
    }).then(keep);

    return () => {
      alive = false;
      unlisten.forEach((off) => off());
    };
  }, [available, describe, finish, toast]);

  // Keep the backend on it: it may have been restarted since the last time.
  useEffect(() => {
    if (!activeId) return;
    const timer = window.setInterval(
      () => void follow(activeId).catch(() => undefined),
      FOLLOW_EVERY_MS,
    );
    return () => window.clearInterval(timer);
  }, [activeId, follow]);

  // Closing the window stops the recording, so ask first.
  useEffect(() => {
    if (!activeId) return;
    let alive = true;
    let off: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        const ok = await confirm({
          title: t("transcribe.record.close.title"),
          description: t("transcribe.record.close.body"),
          confirmLabel: t("transcribe.record.close.confirm"),
          destructive: true,
        });
        if (!ok) event.preventDefault();
        else await captureApi.stop().catch(() => null);
      })
      .then((stopListening) => {
        if (alive) off = stopListening;
        else stopListening();
      });
    return () => {
      alive = false;
      off?.();
    };
  }, [activeId, confirm, t]);

  const start = useCallback(
    async (
      source: RecordSource,
      micDevice: string | null,
      systemDevice: string | null,
      liveText: boolean,
    ) => {
      let started: CaptureStatus;
      try {
        started = await captureApi.start(source, micDevice, systemDevice, liveText);
      } catch (error) {
        throw new Error(describe(error));
      }
      const id = started.id!;
      sources.current.set(id, started.source);
      silence.current = silenceDetector();
      setLevels(QUIET);
      setStatus(started);
      // If the backend is away, the loop above (or `finish`) gets it there later.
      await follow(id).catch(() => undefined);
      setRevision((n) => n + 1);
      return id;
    },
    [describe, follow],
  );

  const setPaused = useCallback((paused: boolean) => {
    void (paused ? captureApi.pause() : captureApi.resume()).catch(() => undefined);
    setStatus((now) => now && { ...now, paused });
    setLevels((now) => ({ ...now, mic: 0, system: 0, silent: false }));
  }, []);
  const pause = useCallback(() => setPaused(true), [setPaused]);
  const resume = useCallback(() => setPaused(false), [setPaused]);

  const stop = useCallback(() => {
    if (!activeId) return;
    void captureApi
      .stop()
      .catch(() => null)
      .then(() => finish(activeId));
  }, [activeId, finish]);

  const recorder = useMemo<Recorder>(
    () => ({
      available,
      activeId,
      paused: status?.paused ?? false,
      liveText: status?.live_text ?? false,
      source: status?.source ?? "mic",
      device: status?.device ?? "",
      finishing,
      revision,
      start,
      pause,
      resume,
      stop,
    }),
    [available, activeId, status?.paused, status?.live_text, status?.source, status?.device, finishing, revision, start, pause, resume, stop],
  );

  return (
    <RecorderContext.Provider value={recorder}>
      <LevelContext.Provider value={levels}>{children}</LevelContext.Provider>
    </RecorderContext.Provider>
  );
}
