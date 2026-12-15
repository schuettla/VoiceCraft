/**
 * The floating indicator of hotkey dictation. It lives in its own small window
 * (never focused, clicks go through) and does two jobs: shows what the shell is
 * doing, and talks to the backend for it, so the shell needs no network code:
 *
 *   listening     -> POST /api/dictation/start
 *   transcribing  -> POST /api/dictation/finish, then hand the text to the shell
 *   cancelled     -> POST /api/dictation/cancel
 *
 * It has its own entry (indicator.html) so it never runs the app's boot or setup.
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AlertTriangle, Check, ClipboardCopy, Loader2, Mic, X } from "lucide-react";
import { ApiError, api } from "./lib/api";
import { invoke, listen, type CaptureStatus } from "./lib/tauri";
import { hasMessage, useT, type MessageKey } from "@/i18n";
import "./index.css";

interface Notice {
  phase: "listening" | "transcribing" | "done" | "cancelled" | "error";
  id: string | null;
  toggle: boolean;
  hotkey: string;
  /** An error code, or what was done with the text. */
  code: string | null;
}

/** Why the backend could not be used, as a code the page has words for. */
function codeFor(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return "backend_down";
    if (error.status === 409) return "not_ready";
  }
  return "failed";
}

/** Run a dictation: the backend half of what the shell announces. */
function drive() {
  // Whether the backend took the start call. Finishing waits for it.
  let started: Promise<boolean> = Promise.resolve(false);

  const abort = async (id: string, code: string) => {
    await invoke("dictation_abort", { code }).catch(() => undefined);
    await api.dictationCancel(id).catch(() => undefined); // no folder left behind
  };

  return async (notice: Notice) => {
    const id = notice.id;
    if (!id) return;
    if (notice.phase === "listening") {
      started = api.dictationStart(id).then(
        () => true,
        async (error) => {
          await abort(id, codeFor(error));
          return false;
        },
      );
    } else if (notice.phase === "transcribing") {
      if (!(await started)) return;
      try {
        const { text, complete } = await api.dictationFinish(id);
        await invoke<string>("dictation_deliver", { text, complete });
      } catch (error) {
        await abort(id, codeFor(error));
      }
    } else if (notice.phase === "cancelled") {
      await started;
      await api.dictationCancel(id).catch(() => undefined);
    }
  };
}

function Indicator() {
  const t = useT();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [level, setLevel] = useState(0);

  useEffect(() => {
    let alive = true;
    const off: (() => void)[] = [];
    const handle = drive();
    const keep = (stop: () => void) => (alive ? off.push(stop) : stop());
    void listen<Notice>("dictation:state", (next) => {
      setNotice(next);
      if (next.phase !== "listening") setLevel(0);
      void handle(next);
    }).then(keep);
    void listen<CaptureStatus>("dictation:level", (next) => setLevel(next.level)).then(keep);
    return () => {
      alive = false;
      off.forEach((stop) => stop());
    };
  }, []);

  if (!notice) return null;

  const word = (key: string, params?: Record<string, string>) =>
    hasMessage(key) ? t(key as MessageKey, params) : t("dictation.ind.error.failed");

  let icon = <Mic className="size-5 text-primary" />;
  let title = "";
  let hint: string | null = null;
  let tone = "border-border";
  switch (notice.phase) {
    case "listening":
      title = notice.toggle
        ? word("dictation.ind.listening.toggle", { hotkey: notice.hotkey })
        : word("dictation.ind.listening.hold");
      // In hold mode the modifier keys are still down, so Esc would be
      // Ctrl+Shift+Esc (the Task Manager): it only cancels the other mode.
      hint = notice.toggle ? word("dictation.ind.listening.esc") : null;
      break;
    case "transcribing":
      icon = <Loader2 className="size-5 animate-spin text-primary" />;
      title = word("dictation.ind.transcribing");
      break;
    case "cancelled":
      icon = <X className="size-5 text-muted-foreground" />;
      title = word("dictation.ind.cancelled");
      break;
    case "done": {
      const code = notice.code ?? "failed";
      const copied = code.startsWith("clipboard");
      const incomplete = code === "incomplete";
      icon = copied ? (
        <ClipboardCopy className="size-5 text-warning" />
      ) : incomplete ? (
        <AlertTriangle className="size-5 text-warning" />
      ) : (
        <Check className="size-5 text-primary" />
      );
      tone = copied || incomplete ? "border-warning/50" : "border-border";
      title = word(`dictation.ind.${code}`);
      break;
    }
    case "error":
      icon = <AlertTriangle className="size-5 text-destructive" />;
      tone = "border-destructive/50";
      title = word(`dictation.ind.error.${notice.code ?? "failed"}`);
      break;
  }

  return (
    <div className="flex h-full items-center p-1.5">
      <div
        className={`flex h-full w-full items-center gap-3 overflow-hidden rounded-full border bg-card px-4 shadow-lg ${tone}`}
      >
        {icon}
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-[13px] font-medium text-foreground">{title}</div>
          {hint && <div className="truncate text-[11px] text-muted-foreground">{hint}</div>}
        </div>
        {notice.phase === "listening" && (
          <div className="h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-100"
              style={{ width: `${Math.min(100, Math.round(Math.sqrt(level) * 140))}%` }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Indicator />
  </StrictMode>,
);
