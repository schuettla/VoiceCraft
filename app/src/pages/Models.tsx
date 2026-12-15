import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Download, FolderOpen, HardDrive, KeyRound, Loader2, X } from "lucide-react";
import { api } from "../lib/api";
import type { AudioEngine, Model, Models, TranscriptionEngine } from "../lib/types";
import { formatBytes } from "../lib/format";
import { useToast } from "../components/Toaster";
import { ExternalLink } from "../components/ExternalLink";
import { useConfirm } from "../components/Confirm";
import { EnginePanel } from "../components/EnginePanel";
import { HfTokenField } from "../components/HfTokenField";
import { LicenseChip } from "../components/ModelPicker";
import { Badge, Empty, Notice, PageHeader, Section, cx } from "../components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { hasMessage, languageName, t as translate, useT, type MessageKey } from "@/i18n";

/** How often to re-poll while at least one download is in flight. */
const ACTIVE_POLL_MS = 1000;
const IDLE_POLL_MS = 15000;

export function ModelsPage() {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState<Models | null>(null);
  const [engines, setEngines] = useState<AudioEngine[]>([]);
  const [transcription, setTranscription] = useState<TranscriptionEngine | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // null until the token field has asked the backend.
  const [tokenReady, setTokenReady] = useState<boolean | null>(null);

  /** Reload models and engines together; throws while the backend is down. */
  const reload = useCallback(async () => {
    const [models, audioEngines, transcribeEngine] = await Promise.all([
      api.listModels(),
      api.listAudioEngines(),
      api.transcriptionEngine(),
    ]);
    setData(models);
    setEngines(audioEngines);
    setTranscription(transcribeEngine);
    setError(null);
  }, []);

  const refresh = useCallback(async () => {
    try {
      await reload();
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, [reload]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const downloading = useMemo(
    () =>
      (data?.models ?? []).some(
        (model) => model.job?.state === "downloading" || model.job?.state === "queued",
      ),
    [data],
  );

  // A download moves bytes every second; an idle page does not need that.
  useEffect(() => {
    const timer = window.setInterval(
      () => void refresh(),
      downloading ? ACTIVE_POLL_MS : IDLE_POLL_MS,
    );
    return () => window.clearInterval(timer);
  }, [downloading, refresh]);

  /** Run a mutation that answers with fresh page state. */
  async function act(id: string, action: () => Promise<Models>, done?: string) {
    setBusy(id);
    try {
      setData(await action());
      if (done) toast(done, "success");
    } catch (caught) {
      toast((caught as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  async function remove(model: Model) {
    const size = model.size_bytes ? ` (${formatBytes(model.size_bytes)})` : "";
    const ok = await confirm({
      title: t("models.delete.title", { title: model.title }),
      description: t("models.delete.body", { size }),
      confirmLabel: t("models.delete.confirm"),
      destructive: true,
    });
    if (!ok) return;
    await act(model.id, () => api.deleteModel(model.id), t("models.removed", { title: model.title }));
  }

  if (error && !data) {
    return (
      <>
        <PageHeader title={t("models.title")} />
        <Empty>{error}</Empty>
      </>
    );
  }

  return (
    <>
      <PageHeader title={t("models.title")} description={t("models.description")} />

      <div className="mx-auto max-w-4xl space-y-6">
        {/* Where the weights live, and the token gated downloads need. */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {data && <Storage data={data} onChange={setData} />}

          {data?.models.some((model) => model.gated) && (
            <div className="space-y-2.5 rounded-lg border border-border bg-card p-4 vc-raised">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="size-4 text-warning" />
                  <h2 className="text-[13px] font-semibold text-foreground">{t("models.hf.title")}</h2>
                </div>
              </div>
              <p className="text-[11.5px] leading-snug text-muted-foreground">
                {t("models.hf.description")}
              </p>
              <HfTokenField onChange={(status) => setTokenReady(status.configured)} />
            </div>
          )}
        </div>

        {/* What the licence chips mean, once, before the lists. */}
        <div className="flex flex-wrap items-center gap-3 px-1 text-[11px] text-muted-foreground">
          <span className="vc-micro">{t("models.legend.title")}</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-(--licence-open)" />
            {t("models.legend.open")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-(--licence-cond)" />
            {t("models.legend.conditional")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-(--licence-nc)" />
            {t("models.legend.nc")}
          </span>
        </div>

        {data?.categories.map((category) => {
          const models = data.models.filter((model) => model.category === category.id);
          if (models.length === 0) return null;
          return (
            <Section
              key={category.id}
              title={
                hasMessage(`models.category.${category.id}`)
                  ? t(`models.category.${category.id}` as MessageKey)
                  : category.label
              }
              description={
                hasMessage(`models.category.${category.id}.sub`)
                  ? t(`models.category.${category.id}.sub` as MessageKey)
                  : undefined
              }
              actions={
                <span className="font-mono text-[10.5px] text-muted-foreground">
                  {t("models.count", { count: models.length })}
                </span>
              }
            >
              <EnginePanel
                engines={
                  category.id === "transcribe"
                    ? transcription
                      ? [transcription]
                      : []
                    : engines.filter((engine) => engine.kind === category.id)
                }
                onChanged={reload}
              />
              <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border bg-card">
                {models.map((model) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    busy={busy === model.id}
                    open={expanded === model.id}
                    needsToken={model.gated && tokenReady === false}
                    onToggle={() =>
                      setExpanded((current) => (current === model.id ? null : model.id))
                    }
                    onDownload={() => act(model.id, () => api.downloadModel(model.id))}
                    onCancel={() => act(model.id, () => api.cancelModelDownload(model.id))}
                    onSelect={() =>
                      act(
                        model.id,
                        () => api.selectModel(model.id),
                        t("models.nowUsed", { title: model.title, engine: model.engine }),
                      )
                    }
                    onDelete={() => remove(model)}
                  />
                ))}
              </div>
            </Section>
          );
        })}
      </div>
    </>
  );
}

/** Where weights live: the shared Hugging Face cache, not the app data dir. */
function Storage({
  data,
  onChange,
}: {
  data: Models;
  onChange: (models: Models) => void;
}) {
  const t = useT();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [path, setPath] = useState(data.models_dir);
  const [busy, setBusy] = useState(false);

  async function save(next: string) {
    setBusy(true);
    try {
      onChange(await api.setModelsDir(next));
      setEditing(false);
      toast(next ? t("models.storage.changed") : t("models.storage.reset"), "success");
    } catch (caught) {
      toast((caught as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  const total = data.used_bytes + (data.free_bytes ?? 0);
  const usedShare = total > 0 ? Math.min(100, (data.used_bytes / total) * 100) : 0;

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4 vc-raised">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <HardDrive className="size-4 text-primary" />
          <h2 className="text-[13px] font-semibold text-foreground">{t("models.storage.title")}</h2>
        </div>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {data.free_bytes != null
            ? t("models.storage.usedFree", {
                used: formatBytes(data.used_bytes),
                free: formatBytes(data.free_bytes),
              })
            : t("models.storage.used", { used: formatBytes(data.used_bytes) })}
        </span>
      </div>

      <div className="h-1.5 overflow-hidden rounded-full bg-ink-800">
        <div className="h-full bg-primary" style={{ width: `${usedShare}%` }} />
      </div>

      {editing ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save(path.trim());
          }}
        >
          <Input
            autoFocus
            value={path}
            spellCheck={false}
            placeholder="D:\models\huggingface"
            onChange={(event) => setPath(event.target.value)}
            className="font-mono text-xs"
          />
          <div className="flex items-center gap-1.5">
            <Button type="submit" size="xs" disabled={busy}>
              {t("common.save")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setPath("");
                void save("");
              }}
            >
              {t("models.storage.reset.button")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                setPath(data.models_dir);
                setEditing(false);
              }}
            >
              {t("common.cancel")}
            </Button>
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">{t("models.storage.help")}</p>
        </form>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <span
            className="selectable-text truncate font-mono text-[11px] text-ink-200"
            title={data.models_dir}
          >
            {data.models_dir}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="xs"
              variant="secondary"
              onClick={() =>
                api.openModelsDir().catch((caught) => toast((caught as Error).message, "error"))
              }
            >
              <FolderOpen className="size-3" /> {t("common.open")}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setEditing(true)}>
              {t("models.storage.change")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function ModelRow({
  model,
  busy,
  open,
  needsToken,
  onToggle,
  onDownload,
  onCancel,
  onSelect,
  onDelete,
}: {
  model: Model;
  busy: boolean;
  open: boolean;
  /** Gated, and no Hugging Face token is available yet. */
  needsToken: boolean;
  onToggle: () => void;
  onDownload: () => void;
  onCancel: () => void;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  const job = model.job;
  const running = job?.state === "downloading" || job?.state === "queued";
  // The enhancer works on a finished take: it has no voices and there is nothing
  // to choose between, so the engine-and-checkpoint wording doesn't apply.
  const enhancer = model.category === "enhance";
  // Neither it nor transcription makes speech, so the voice wording doesn't apply.
  const transcriber = model.category === "transcribe";
  const noVoices = enhancer || transcriber;
  const size = model.downloaded
    ? formatBytes(model.size_bytes)
    : formatBytes(model.download_estimate_bytes);

  return (
    <div className="transition-colors">
      <div
        role="button"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onToggle();
          }
        }}
        aria-expanded={open}
        className="flex w-full cursor-default items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/35"
      >
        <span className="mt-1 shrink-0">
          <StateIcon model={model} running={Boolean(running)} />
        </span>

        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] font-semibold text-foreground">{model.title}</span>
            {model.active && !noVoices && (
              <Badge tone="busy" dot>
                {t("models.badge.inUse")}
              </Badge>
            )}
            <LicenseBadge model={model} />
            {model.unavailable_reason && <Badge tone="bad">{t("models.badge.newerGpu")}</Badge>}
            {!model.engine_available && !model.unavailable_reason && (
              <Badge tone="warn">{t("models.badge.engineMissing")}</Badge>
            )}
            {model.gated && <Badge tone="warn">{t("models.gated")}</Badge>}
          </span>
          <span className="block text-xs leading-snug text-muted-foreground">{model.summary}</span>

          {running && (
            <span className="block max-w-md space-y-1 pt-1">
              {/* The published size is an estimate, so clamp rather than overflow the bar. */}
              <Progress
                className="h-1"
                value={
                  job?.total_bytes ? Math.min(100, (job.downloaded_bytes / job.total_bytes) * 100) : 0
                }
              />
              <span className="flex justify-between font-mono text-[10.5px] tabular-nums text-muted-foreground">
                <span>{progressLabel(job!)}</span>
                <span>
                  {formatBytes(job?.downloaded_bytes ?? 0)} / {formatBytes(job?.total_bytes ?? 0)}
                </span>
              </span>
            </span>
          )}

          {job?.state === "failed" && job.error && (
            <span className="block text-[11px] text-coral-red">{job.error}</span>
          )}
        </span>

        <span className="flex shrink-0 items-center gap-3 self-center">
          <span className="font-mono text-xs tabular-nums text-ink-200">{size}</span>
          <ChevronDown
            className={cx(
              "size-4 text-muted-foreground transition-transform",
              open && "rotate-180",
            )}
          />
        </span>
      </div>

      {open && (
        <div className="space-y-3 border-t border-border/60 bg-(--vc-well) px-11 py-3.5 text-xs">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3">
            <Detail label={t("models.detail.repository")}>
              <span className="font-mono text-[11px] text-foreground">{model.repo_id}</span>
            </Detail>
            <Detail label={t("models.detail.engine")}>{model.engine}</Detail>
            {!noVoices && (
              <Detail label={t("models.detail.cloning")}>
                {model.clones_voices ? t("models.detail.cloning.yes") : t("models.detail.cloning.no")}
              </Detail>
            )}
            <Detail label={t("models.detail.hardware")}>
              {model.needs_gpu
                ? t("models.detail.gpu")
                : model.engine === "whisper"
                  ? t("models.detail.gpuOrCpu")
                  : t("models.detail.cpu")}
            </Detail>
            {/* Whisper's ~99 languages are in its summary, not a list worth printing. */}
            {(!transcriber || model.languages.length > 0) && (
              <Detail label={t("models.detail.languages")}>
                <span className="truncate" title={model.languages.map(languageName).join(", ")}>
                  {model.languages.map(languageName).join(", ") || "—"}
                </span>
              </Detail>
            )}
            <Detail label={t("models.detail.onDisk")}>
              <span className="font-mono">
                {model.downloaded ? formatBytes(model.size_bytes) : t("models.detail.notDownloaded")}
              </span>
            </Detail>
          </dl>

          <LicenseLine model={model} />

          {model.unavailable_reason && <Notice tone="info">{model.unavailable_reason}</Notice>}

          {model.shared_with.length > 0 && (
            <p className="text-muted-foreground">{t("models.shared")}</p>
          )}

          {model.notes.length > 0 && (
            <ul className="space-y-1">
              {model.notes.map((note) => (
                <li key={note} className="flex gap-2 text-[11.5px] text-ink-200">
                  <span aria-hidden="true" className="text-muted-foreground">·</span>
                  <span>{note}</span>
                </li>
              ))}
            </ul>
          )}

          {model.path && (
            <p className="truncate font-mono text-[10.5px] text-muted-foreground" title={model.path}>
              {model.path}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {running ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={onCancel}>
                <X className="size-3.5" /> {t("models.cancelDownload")}
              </Button>
            ) : model.downloaded ? (
              <>
                {!model.active && (
                  <Button
                    size="sm"
                    disabled={busy || !!model.unavailable_reason}
                    onClick={onSelect}
                  >
                    <Check className="size-3.5" /> {t("models.use")}
                  </Button>
                )}
                <Button size="sm" variant="destructive" disabled={busy} onClick={onDelete}>
                  {t("models.delete.confirm")}
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  disabled={busy || needsToken || !!model.unavailable_reason}
                  onClick={onDownload}
                >
                  <Download className="size-3.5" />
                  {t("models.download.withSize", { size: formatBytes(model.download_estimate_bytes) })}
                </Button>
                {needsToken && !model.unavailable_reason && (
                  <span className="text-[11px] text-warning">{t("models.needsToken")}</span>
                )}
              </>
            )}

            {model.active && model.downloaded && !noVoices && (
              <span className="text-[11px] text-muted-foreground">
                {t("models.usesCheckpoint", { engine: model.engine })}
              </span>
            )}
            {!model.engine_available && !model.unavailable_reason && (
              <span className="text-[11px] text-warning">
                {model.optional_engine
                  ? t("models.engineMissing.optional", { engine: model.engine })
                  : t("models.engineMissing.required", { engine: model.engine })}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function progressLabel(job: {
  state: string;
  downloaded_bytes: number;
  total_bytes: number;
}): string {
  if (job.state === "queued") return translate("models.queued");
  const percent = job.total_bytes
    ? Math.min(99, Math.floor((job.downloaded_bytes / job.total_bytes) * 100))
    : 0;
  return `${percent}% · ${formatBytes(job.downloaded_bytes)}`;
}

/** Downloaded / in flight / not here yet, as a glyph the eye can scan down. */
function StateIcon({ model, running }: { model: Model; running: boolean }) {
  if (running) return <Loader2 className="size-4 animate-spin text-primary" />;
  if (model.downloaded) {
    return (
      <span className="flex size-4 items-center justify-center rounded-full bg-pulse-green/20 text-pulse-green">
        <Check className="size-2.5 stroke-[3]" />
      </span>
    );
  }
  return <span className="ml-0.5 mt-0.5 block size-3 rounded-full border border-ink-500" />;
}

/** License tier chip (docs/audio-roadmap.md §1.1): open stays quiet, the rest speak up. */
function LicenseBadge({ model }: { model: Model }) {
  return <LicenseChip tier={model.license_tier} name={model.license_name} />;
}

const TIER_TEXT: Record<Model["license_tier"], MessageKey | null> = {
  open: null,
  conditional: "models.license.conditional",
  noncommercial: "models.license.noncommercial",
};

/** License name, what the tier means, and where to read the terms. */
function LicenseLine({ model }: { model: Model }) {
  const t = useT();
  const text = TIER_TEXT[model.license_tier] ? t(TIER_TEXT[model.license_tier]!) : null;
  if (!model.license_name && !model.license_url && !text && !model.gated) return null;
  return (
    <div className="space-y-1 rounded-md border border-border bg-card px-3 py-2 text-[11.5px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          {t("models.license")}: {model.license_name ?? t("models.license.see")}
          {model.gated && t("models.license.gated")}
        </span>
        {model.license_url && (
          <ExternalLink href={model.license_url} className="text-[11px] text-primary hover:underline">
            {t("models.readTerms")}
          </ExternalLink>
        )}
      </div>
      {text && <p className="text-muted-foreground">{text}</p>}
    </div>
  );
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10.5px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate text-foreground">{children}</dd>
    </div>
  );
}
