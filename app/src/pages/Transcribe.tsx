import { useCallback, useEffect, useRef, useState } from "react";
import { Captions, FileAudio, Loader2, Mic, Monitor, Upload, Users } from "lucide-react";
import { api } from "../lib/api";
import type { TranscriptionEngine, TranscriptStatus, TranscriptSummary } from "../lib/types";
import { formatDuration, formatWhen } from "../lib/format";
import { EngineGate } from "../components/EngineGate";
import { useToast } from "../components/Toaster";
import { Badge, Empty, PageHeader } from "../components/common";
import { SearchIcon } from "../components/icons";
import { TranscriptView } from "../components/transcribe/TranscriptView";
import type { VoiceDraft } from "./Profiles";
import { RecordDialog } from "../components/transcribe/RecordDialog";
import { useRecorder } from "../components/transcribe/recorder";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useT, type MessageKey } from "@/i18n";

const ACTIVE_POLL_MS = 1000;
const IDLE_POLL_MS = 8000;
const ENGINE_POLL_MS = 4000;
const SEARCH_DELAY_MS = 250;

const BADGE: Partial<
  Record<TranscriptStatus, { tone: "busy" | "neutral" | "bad"; label: MessageKey }>
> = {
  queued: { tone: "neutral", label: "transcribe.status.queued" },
  processing: { tone: "busy", label: "transcribe.status.processing" },
  failed: { tone: "bad", label: "transcribe.status.failed" },
  cancelled: { tone: "neutral", label: "transcribe.status.cancelled" },
};

/** Speech to text: every transcript on the left, the open one on the right. */
export function TranscribePage({
  selected,
  onSelect,
  onOpenModels,
  onOpenGenerate,
  onOpenEditor,
  onMakeVoice,
}: {
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Take the user to the Models page (install the engine, download the model). */
  onOpenModels: () => void;
  /** Open Generate with this text as its script. */
  onOpenGenerate: (text: string) => void;
  /** Take the user to the Editor (a recording was added to its media bin). */
  onOpenEditor: () => void;
  /** Open the Profiles form with a clip and its words filled in. */
  onMakeVoice: (draft: VoiceDraft) => void;
}) {
  const t = useT();
  const toast = useToast();
  const [engine, setEngine] = useState<TranscriptionEngine | null>(null);
  const [list, setList] = useState<TranscriptSummary[] | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(""); // `query`, once typing pauses
  const [importing, setImporting] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const recorder = useRecorder();
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(0);
  // Read through a ref, so `refresh` (which the open transcript depends on) stays
  // the same function while the search changes.
  const searched = useRef(search);
  searched.current = search;

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const refresh = useCallback(async () => {
    const request = (latest.current += 1);
    try {
      const rows = await api.listTranscripts(searched.current);
      if (request === latest.current) setList(rows); // a slower, older answer is dropped
    } catch {
      /* the status bar reports an unreachable backend */
    }
  }, []);

  const working = !!list?.some(
    (row) => row.status === "queued" || row.status === "processing" || row.live,
  );
  const { revision } = recorder; // a recording started or ended
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(refresh, working ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh, working, search, revision]);

  // Until it is ready, keep asking: an install or download may finish meanwhile.
  const ready = engine?.ready ?? false;
  useEffect(() => {
    const check = () => api.transcriptionEngine().then(setEngine).catch(() => undefined);
    void check();
    if (ready) return;
    const timer = window.setInterval(check, ENGINE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [ready]);

  const deleted = useCallback(() => {
    onSelect(null);
    void refresh();
  }, [onSelect, refresh]);

  async function open(files: File[]) {
    setImporting(true);
    let first: string | null = null;
    for (const file of files) {
      try {
        const created = await api.createTranscript({ file });
        first ??= created.id;
      } catch (error) {
        toast((error as Error).message, "error");
      }
    }
    setImporting(false);
    if (first) {
      setQuery("");
      onSelect(first);
    }
    void refresh();
  }

  const openButton = (
    <Button size="sm" disabled={!ready || importing} onClick={() => input.current?.click()}>
      {importing ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
      {importing ? t("transcribe.importing") : t("transcribe.openFile")}
    </Button>
  );

  const recordButton = (
    <Button
      size="sm"
      variant="secondary"
      disabled={!recorder.available || !!recorder.activeId}
      title={recorder.available ? undefined : t("tauri.desktopOnly")}
      onClick={() => setRecordOpen(true)}
    >
      <Mic className="size-3.5" />
      {t("transcribe.record")}
    </Button>
  );

  const actions = (
    <>
      {recordButton}
      {openButton}
    </>
  );

  return (
    <div className="flex h-full min-w-0 flex-col">
      <PageHeader title={t("transcribe.title")} description={t("transcribe.description")} actions={actions} />
      {recordOpen && (
        <RecordDialog
          onClose={() => setRecordOpen(false)}
          onOpenModels={onOpenModels}
          onStarted={(id) => {
            setQuery("");
            onSelect(id);
          }}
        />
      )}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept="audio/*,video/*,.mkv,.opus"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = ""; // so the same file can be picked again
          if (files.length) void open(files);
        }}
      />

      <div className="flex min-h-0 flex-1">
        <div className="flex w-64 shrink-0 flex-col border-r border-border bg-card/45 xl:w-72">
          <div className="relative border-b border-border p-2">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              maxLength={200}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("transcribe.search")}
              aria-label={t("transcribe.search")}
              className="h-8 pl-7 text-xs"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list?.length === 0 && (
              <p className="px-3 py-4 text-xs text-muted-foreground">
                {search ? t("transcribe.noMatches") : t("transcribe.noneYet")}
              </p>
            )}
            {list?.map((row) => (
              <ListRow
                key={row.id}
                row={row}
                open={row.id === selected}
                onClick={() => onSelect(row.id)}
                recording={row.id === recorder.activeId}
                finishing={row.live || recorder.finishing.has(row.id)}
              />
            ))}
          </div>
        </div>

        <div className="min-h-0 min-w-0 flex-1">
          {selected ? (
            <TranscriptView
              key={selected}
              id={selected}
              onChanged={refresh}
              onDeleted={deleted}
              onOpenGenerate={onOpenGenerate}
              onOpenEditor={onOpenEditor}
              onMakeVoice={onMakeVoice}
            />
          ) : (
            <div className="h-full overflow-y-auto p-5">
              <div className="mx-auto h-full max-w-xl">
                <EngineGate
                  engine={engine}
                  loading={engine === null}
                  subject={t("transcribe.subject")}
                  noun={t("transcribe.noun")}
                  onOpenModels={onOpenModels}
                >
                  {() => (
                    <Empty
                      className="h-full"
                      icon={<Captions className="size-5" />}
                      title={t("transcribe.empty.title")}
                      action={
                        <div className="flex gap-2">
                          {recordButton}
                          {openButton}
                        </div>
                      }
                    >
                      {t("transcribe.empty.body")}
                    </Empty>
                  )}
                </EngineGate>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ListRow({
  row,
  open,
  onClick,
  recording,
  finishing,
}: {
  row: TranscriptSummary;
  open: boolean;
  onClick: () => void;
  /** The shell is writing it right now. */
  recording: boolean;
  /** Stopped, and its transcript is being completed. */
  finishing: boolean;
}) {
  const t = useT();
  const Icon = { mic: Mic, system: Monitor, both: Users, file: FileAudio }[row.source];
  const badge =
    row.status !== "recording"
      ? BADGE[row.status]
      : recording
        ? ({ tone: "bad", label: "transcribe.status.recording" } as const)
        : finishing
          ? ({ tone: "busy", label: "transcribe.status.finishing" } as const)
          : ({ tone: "neutral", label: "transcribe.status.interrupted" } as const);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={open}
      className={cn(
        "flex w-full gap-2.5 border-b border-border/60 px-3 py-2 text-left transition-colors",
        open ? "bg-(--vc-primary-soft)/55" : "hover:bg-accent/35",
      )}
    >
      <Icon className={cn("mt-0.5 size-3.5 shrink-0", open ? "text-primary" : "text-muted-foreground")} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] font-medium text-foreground">{row.title}</span>
        {row.snippet && (
          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{row.snippet}</span>
        )}
        <span className="mt-1 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
          <span className="truncate">{formatWhen(row.created_at)}</span>
          {row.duration_seconds != null && (
            <span className="font-mono tabular-nums">{formatDuration(row.duration_seconds)}</span>
          )}
          {badge && (
            <Badge tone={badge.tone} className="ml-auto">
              {t(badge.label)}
              {row.status === "processing" && row.progress ? ` ${Math.floor(row.progress * 100)}%` : ""}
            </Badge>
          )}
        </span>
      </span>
    </button>
  );
}
