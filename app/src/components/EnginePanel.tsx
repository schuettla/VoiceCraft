import { useEffect, useRef, useState } from "react";
import { Loader2, Wrench } from "lucide-react";
import type { AudioEngine } from "../lib/types";
import { formatBytes } from "../lib/format";
import { isTauri, listen, setupApi, type EngineState } from "../lib/tauri";
import { useConfirm } from "./Confirm";
import { useToast } from "./Toaster";
import { Badge, Notice } from "./common";
import { Button } from "@/components/ui/button";
import { t as translate, useT } from "@/i18n";

/** What a row reads of an engine (music, sound effects or transcription). */
export type PanelEngine = Pick<
  AudioEngine,
  "name" | "label" | "installed" | "supported" | "unsupported_reason" | "download_estimate_bytes"
>;

/** Keep the tail only; a package install prints hundreds of lines. */
const LOG_LINES = 200;
/** The backend is restarted after a job; wait this long for it to answer again. */
const RESTART_WAIT_ATTEMPTS = 30;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Install / remove the Python packages of the on-demand engines.
 *
 * Weights are separate (the model list below). An install stops the backend,
 * runs `uv pip install` in the shared runtime and starts the backend again, so
 * the log streams from the desktop shell, not from the API.
 */
export function EnginePanel({
  engines,
  onChanged,
}: {
  engines: PanelEngine[];
  /** Reload the page state. Must throw while the backend isn't answering. */
  onChanged: () => Promise<void>;
}) {
  const t = useT();
  const confirm = useConfirm();
  const toast = useToast();
  const [job, setJob] = useState<{ engine: string; action: "install" | "uninstall" } | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [failure, setFailure] = useState<{ engine: string; message: string } | null>(null);
  const logRef = useRef<HTMLPreElement>(null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const labels = useRef<Record<string, string>>({});
  labels.current = Object.fromEntries(engines.map((e) => [e.name, e.label]));

  useEffect(() => {
    const unlisteners: Promise<() => void>[] = [
      listen<string>("setup:log", (line) =>
        setLog((current) => [...current.slice(-LOG_LINES), line]),
      ),
      listen<EngineState>("engine:state", (event) => {
        if (event.state === "running") {
          setJob({ engine: event.engine, action: event.action });
          return;
        }
        setJob(null);
        if (event.state === "failed") {
          setFailure({ engine: event.engine, message: event.detail ?? translate("enginePanel.installFailed") });
        } else {
          const label = labels.current[event.engine] ?? event.engine;
          toast(translate(event.action === "install" ? "enginePanel.installed" : "enginePanel.removed", { name: label }), "success");
        }
        void waitForBackend();
      }),
    ];
    return () => {
      unlisteners.forEach((promise) => void promise.then((off) => off()));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  async function waitForBackend() {
    for (let attempt = 0; attempt < RESTART_WAIT_ATTEMPTS; attempt += 1) {
      try {
        await onChangedRef.current();
        return;
      } catch {
        await sleep(1000);
      }
    }
  }

  async function run(engine: PanelEngine, action: "install" | "uninstall") {
    // One package serves both Stable Audio 3 engines (music and sound effects),
    // so changing one changes the other. Say so before it happens.
    const shared = engine.name.startsWith("sa3_") ? `\n\n${t("enginePanel.sharedNote")}` : "";
    const ok =
      action === "install"
        ? await confirm({
            title: t("enginePanel.installTitle", { name: engine.label }),
            description:
              `${t("enginePanel.installBody", { name: engine.label })}\n\n` +
              (engine.download_estimate_bytes
                ? t("enginePanel.modelSized", { size: formatBytes(engine.download_estimate_bytes) })
                : t("enginePanel.model")) +
              shared,
            confirmLabel: t("gate.installEngine"),
          })
        : await confirm({
            title: t("enginePanel.removeTitle", { name: engine.label }),
            description: t("enginePanel.removeBody") + shared,
            confirmLabel: t("enginePanel.removeEngine"),
            destructive: true,
          });
    if (!ok) return;

    setFailure(null);
    setLog([]);
    setJob({ engine: engine.name, action });
    try {
      await (action === "install"
        ? setupApi.installEngine(engine.name)
        : setupApi.uninstallEngine(engine.name));
    } catch (caught) {
      setJob(null);
      setFailure({ engine: engine.name, message: (caught as Error).message });
    }
  }

  const desktop = isTauri();
  if (engines.length === 0) return null;

  return (
    // Rows in the same list language as the model rows that follow: a soft
    // secondary fill, so the weights below stay the focus.
    <div className="space-y-2">
      {engines.map((engine) => {
        const mine = job?.engine === engine.name;
        const otherBusy = job !== null && !mine;
        return (
          <div key={engine.name} className="space-y-2 rounded-md border border-border bg-secondary/40 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <Wrench className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-[12.5px] font-semibold text-foreground">{engine.label}</span>
              <span className="text-xs text-muted-foreground">{t("enginePanel.engineSuffix")}</span>
              <Badge
                tone={engine.installed ? "good" : "neutral"}
                dot
                pulse={mine}
              >
                {mine
                  ? job.action === "install"
                    ? t("enginePanel.installing")
                    : t("enginePanel.removing")
                  : engine.installed
                    ? t("common.installed")
                    : t("common.notInstalled")}
              </Badge>
              {!engine.supported && <Badge tone="bad">{t("enginePanel.cantRunHere")}</Badge>}

              <span className="ml-auto flex shrink-0 items-center gap-2">
                {mine ? (
                  <Loader2 className="size-3.5 animate-spin text-primary" />
                ) : engine.installed ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={!desktop || job !== null}
                    onClick={() => run(engine, "uninstall")}
                  >
                    {t("enginePanel.removeEngine")}
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={!desktop || job !== null || !engine.supported}
                    onClick={() => run(engine, "install")}
                  >
                    {t("gate.installEngine")}
                  </Button>
                )}
              </span>
            </div>

            {!engine.supported && engine.unsupported_reason && (
              <p className="pl-[1.6rem] text-xs text-muted-foreground">{engine.unsupported_reason}</p>
            )}
            {!desktop && (
              <p className="pl-[1.6rem] text-xs text-muted-foreground">
                {t("enginePanel.desktopOnly")}
              </p>
            )}
            {otherBusy && (
              <p className="pl-[1.6rem] text-xs text-muted-foreground">
                {t("enginePanel.otherBusy")}
              </p>
            )}

            {failure?.engine === engine.name && (
              <Notice tone="bad" className="ml-[1.6rem]">
                {failure.message}
              </Notice>
            )}

            {(mine || (failure?.engine === engine.name && log.length > 0)) && (
              <pre
                ref={mine ? logRef : undefined}
                className="vc-well vc-mono selectable-text max-h-40 overflow-auto rounded-sm p-2 text-[10.5px] leading-snug text-ink-200"
              >
                {log.join("\n") || t("enginePanel.starting")}
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
}
