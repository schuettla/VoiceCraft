import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { isTauri, listen, setupApi, type SetupStatus, type SetupStep } from "../lib/tauri";
import { Check, Circle, CircleAlert, Loader2, ShieldCheck, Terminal, X } from "lucide-react";
import { Notice, cx } from "../components/common";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { LanguagePicker } from "../components/LanguagePicker";
import { BrandMark } from "../components/AppSidebar";
import { t as translate, useT, type MessageKey } from "@/i18n";

type StepId = SetupStep["step"];
type StepState = SetupStep["state"] | "pending";

const STEPS: { id: StepId; label: MessageKey; detail: MessageKey }[] = [
  { id: "python", label: "setup.step.python", detail: "setup.step.python.detail" },
  { id: "runtime", label: "setup.step.runtime", detail: "setup.step.runtime.detail" },
  { id: "ffmpeg", label: "setup.step.ffmpeg", detail: "setup.step.ffmpeg.detail" },
  { id: "torch", label: "setup.step.torch", detail: "setup.step.torch.detail" },
  { id: "engines", label: "setup.step.engines", detail: "setup.step.engines.detail" },
  { id: "model", label: "setup.step.model", detail: "setup.step.model.detail" },
];

const STATE_LABEL: Record<StepState, MessageKey> = {
  pending: "setup.state.pending",
  running: "setup.state.running",
  done: "setup.state.done",
  failed: "setup.state.failed",
  skipped: "setup.state.skipped",
};

/** First-run onboarding: installs everything the app needs to actually run. */
export function SetupPage({ onReady }: { onReady: () => void }) {
  const t = useT();
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [states, setStates] = useState<Record<StepId, StepState>>({
    python: "pending",
    runtime: "pending",
    ffmpeg: "pending",
    torch: "pending",
    engines: "pending",
    model: "pending",
  });
  const [log, setLog] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forceCpu, setForceCpu] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await setupApi.status());
    } catch {
      /* browser preview — nothing to report */
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const unlisteners: Promise<() => void>[] = [
      listen<string>("setup:log", (line) =>
        // Keep the tail only; a torch install prints thousands of lines.
        setLog((current) => [...current.slice(-400), line]),
      ),
      listen<SetupStep>("setup:step", (step) =>
        setStates((current) => ({ ...current, [step.step]: step.state })),
      ),
      listen<void>("setup:done", async () => {
        setRunning(false);
        await refresh();
        // The backend is up by the time this fires; confirm before switching,
        // and give it one explicit nudge if it isn't answering yet.
        for (let attempt = 0; attempt < 25; attempt += 1) {
          try {
            await api.health();
            onReady();
            return;
          } catch {
            if (attempt === 8) {
              await setupApi.startBackend().catch(() => {});
            }
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
        }
        setError(translate("setup.backendSilent"));
      }),
      listen<string>("setup:failed", (message) => {
        setRunning(false);
        setError(message);
      }),
    ];
    return () => {
      unlisteners.forEach((promise) => void promise.then((off) => off()));
    };
  }, [onReady, refresh]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  async function start() {
    setError(null);
    setLog([]);
    setRunning(true);
    setStates({
      python: "pending",
      runtime: "pending",
      ffmpeg: "pending",
      torch: "pending",
      engines: "pending",
      model: "pending",
    });
    try {
      await setupApi.install(forceCpu);
    } catch (caught) {
      setRunning(false);
      setError((caught as Error).message);
    }
  }

  /** Start the backend and only enter the studio once it answers. */
  async function startBackendAndEnter() {
    setError(null);
    try {
      await setupApi.startBackend();
    } catch (caught) {
      setError((caught as Error).message);
      return;
    }
    for (let attempt = 0; attempt < 15; attempt += 1) {
      try {
        await api.health();
        onReady();
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    setError(t("setup.backendStill"));
  }

  const finished = STEPS.filter((step) => states[step.id] === "done" || states[step.id] === "skipped").length;
  const gpu = status?.gpu;
  const isMac = status?.platform === "macos";
  const needsUpdate = Boolean(status?.needs_runtime_update);
  // An outdated runtime can't be entered or "skipped": it has to be rebuilt first.
  const alreadyInstalled = Boolean(status?.engines) && !needsUpdate;

  return (
    <div className="mx-auto max-w-4xl py-7">
      {/* Who this is, and in which language. */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <BrandMark className="size-6" />
          <span className="text-[13px] font-semibold text-foreground">VoiceCraft</span>
          <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
            {t("setup.engineSetup")}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{t("setup.language")}</span>
          <LanguagePicker className="w-40" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: the welcome, this machine, and the six install steps. */}
        <div className="space-y-5 lg:col-span-7">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 rounded-sm border border-(--vc-primary-border) bg-(--vc-primary-soft) px-2 py-0.5 text-[10.5px] font-medium text-primary">
              <ShieldCheck className="size-3" /> {t("setup.localStudio")}
            </div>
            <h1 className="vc-heading text-2xl font-semibold text-foreground">
              {t("setup.welcome")} VoiceCraft
            </h1>
            <p className="max-w-lg text-[13px] leading-relaxed text-muted-foreground">
              {t("setup.intro")}
            </p>
          </div>

          <div className="rounded-lg border border-border bg-card p-3.5 vc-raised">
            <div className="vc-micro mb-2.5 flex items-center gap-1.5 text-muted-foreground">
              {t("setup.machine")}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
              <div className="min-w-0">
                <dt className="text-[10.5px] text-muted-foreground">{t("setup.graphics")}</dt>
                <dd className="truncate font-medium text-foreground">
                  {isMac ? (
                    <span className="text-pulse-green">{t("setup.apple")}</span>
                  ) : gpu ? (
                    <span className="text-pulse-green">{t("setup.cuda", { gpu })}</span>
                  ) : (
                    <span className="text-warning">{t("setup.noGpu")}</span>
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[10.5px] text-muted-foreground">Python</dt>
                <dd className="truncate font-mono text-foreground">
                  {status?.python_version ?? (
                    <span className="text-warning">{t("setup.pythonLater")}</span>
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[10.5px] text-muted-foreground">ffmpeg</dt>
                <dd className="truncate font-mono text-foreground">
                  {status?.ffmpeg ? (
                    <span className="text-pulse-green">{t("setup.found")}</span>
                  ) : (
                    <span className="text-warning">{t("setup.ffmpegLater")}</span>
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[10.5px] text-muted-foreground">{t("setup.location")}</dt>
                <dd
                  className="truncate font-mono text-[10.5px] text-ink-200"
                  title={status?.data_dir}
                >
                  {status?.data_dir ?? "…"}
                </dd>
              </div>
            </dl>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0">
                <h2 className="vc-micro text-muted-foreground">
                  {needsUpdate
                    ? t("setup.updateTitle")
                    : alreadyInstalled
                      ? t("setup.installedTitle")
                      : t("setup.installTitle")}
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground/85">
                  {needsUpdate
                    ? t("setup.updateBody")
                    : alreadyInstalled
                      ? t("setup.installedBody")
                      : t("setup.installBody")}
                </p>
              </div>
              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                {t("setup.progress", { done: finished, total: STEPS.length })}
              </span>
            </div>

            <div className="h-1 overflow-hidden rounded-full bg-ink-800">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-300"
                style={{ width: `${(finished / STEPS.length) * 100}%` }}
              />
            </div>

            <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border bg-card">
              {STEPS.map((item, index) => (
                <div
                  key={item.id}
                  className={cx(
                    "flex items-center gap-3 px-4 py-2.5 text-xs",
                    states[item.id] === "running" && "bg-(--vc-primary-soft)/40",
                  )}
                >
                  <span className="w-4 font-mono text-[10px] text-muted-foreground">{index + 1}</span>
                  <StepGlyph state={states[item.id]} />
                  <div className="min-w-0 flex-1">
                    <div
                      className={cx(
                        "font-medium",
                        states[item.id] === "pending" ? "text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {t(item.label)}
                    </div>
                    <div className="truncate text-[11px] text-muted-foreground">{t(item.detail)}</div>
                  </div>
                  <span className="font-mono text-[10px] tracking-wide text-muted-foreground uppercase">
                    {t(STATE_LABEL[states[item.id]])}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {error && (
            <Notice tone="bad" title={t("setup.failedTitle")}>
              {error}
            </Notice>
          )}

          {!isMac && (
            <div className="flex items-center gap-2">
              <Checkbox
                id="force-cpu"
                checked={forceCpu}
                disabled={running}
                onCheckedChange={(next) => setForceCpu(next === true)}
              />
              <Label htmlFor="force-cpu" className="text-xs font-normal text-ink-200">
                {t("setup.forceCpu")}
              </Label>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <Button size="lg" disabled={running || !isTauri()} onClick={start}>
              {running && <Loader2 className="size-4 animate-spin" />}
              {running
                ? needsUpdate
                  ? t("setup.updating")
                  : t("setup.installing")
                : needsUpdate
                  ? t("setup.updateContinue")
                  : alreadyInstalled
                    ? t("setup.reinstall")
                    : t("setup.installContinue")}
            </Button>
            {alreadyInstalled && !running && (
              <Button size="lg" variant="ghost" onClick={startBackendAndEnter}>
                {t("setup.skip")}
              </Button>
            )}
            {running && (
              <span className="text-xs text-muted-foreground">{t("setup.leaveRunning")}</span>
            )}
          </div>
        </div>

        {/* Right: the live monospace log. */}
        <div className="flex max-h-[540px] min-h-[340px] flex-col overflow-hidden rounded-lg border border-border bg-(--vc-well) vc-well lg:col-span-5">
          <div className="flex items-center justify-between border-b border-border bg-card/70 px-3 py-2">
            <span className="vc-micro inline-flex items-center gap-1.5 text-muted-foreground">
              <Terminal className="size-3 text-primary" /> {t("setup.log")}
            </span>
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
              {t("setup.logLines", { count: log.length })}
            </span>
          </div>
          <div
            ref={logRef}
            className="selectable-text flex-1 overflow-y-auto p-3 font-mono text-[10.5px] leading-[1.6] break-all whitespace-pre-wrap text-ink-200"
          >
            {log.length > 0 ? log.join("\n") : <span className="text-muted-foreground">—</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

function StepGlyph({ state }: { state: StepState }) {
  if (state === "done") {
    return (
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-pulse-green/20 text-pulse-green">
        <Check className="size-2.5 stroke-[3]" />
      </span>
    );
  }
  if (state === "running") return <Loader2 className="size-4 shrink-0 animate-spin text-primary" />;
  if (state === "failed") return <X className="size-4 shrink-0 text-destructive" />;
  if (state === "skipped") return <CircleAlert className="size-3.5 shrink-0 text-muted-foreground" />;
  return <Circle className="size-3.5 shrink-0 text-ink-500" />;
}
