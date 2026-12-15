import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines,
  Copy,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Replace,
  RotateCcw,
  Send,
  Sparkles,
} from "lucide-react";
import { api, ApiError } from "../../lib/api";
import type { Transcript, TranscriptFormat } from "../../lib/types";
import { formatDuration, formatWhen } from "../../lib/format";
import { useAudio } from "../AudioPlayer";
import { useConfirm } from "../Confirm";
import { useToast } from "../Toaster";
import { Empty, IconButton, Notice } from "../common";
import { DownloadIcon, TrashIcon } from "../icons";
import type { VoiceDraft } from "../../pages/Profiles";
import { SPEAKER, SpeakerTag, TranscriptLine } from "./TranscriptLine";
import { RecordingBar } from "./RecordingControls";
import { useRecorder } from "./recorder";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { languageName, useT } from "@/i18n";

const POLL_MS = 1000;
const RECORDING_POLL_MS = 400; // live text
const FORMATS: TranscriptFormat[] = ["txt", "md", "srt", "vtt", "json"];

const isActive = (item: Transcript | null) =>
  item?.status === "queued" || item?.status === "processing" || item?.status === "recording";

const NO_PARTIALS: Transcript["partials"] = [];

// A voice's reference clip: what the cloning engines take (the backend checks it too).
const SAMPLE_MIN_SECONDS = 5;
const SAMPLE_MAX_SECONDS = 30;
// What one Generate script takes (the backend's limit on a generation's text).
const SCRIPT_MAX_CHARS = 10_000;

/** A poll carries the header and only the new lines; add those to what is shown. */
function merge(current: Transcript | null, next: Transcript): Transcript {
  if (!current) return next;
  const known = new Set(current.segments.map((segment) => segment.id));
  const added = next.segments.filter((segment) => !known.has(segment.id));
  if (!added.length) return { ...next, segments: current.segments };
  // Two channels finish their lines in their own time, so a new line can belong
  // before an older one: keep them in the order they were spoken.
  const segments = [...current.segments, ...added].sort((a, b) => a.start - b.start || a.id - b.id);
  return { ...next, segments };
}

/** The open transcript: its text, its audio and what can be done with them. */
export function TranscriptView({
  id,
  onChanged,
  onDeleted,
  onOpenGenerate,
  onOpenEditor,
  onMakeVoice,
}: {
  id: string;
  /** Something the list shows has changed. */
  onChanged: () => void;
  /** It is gone (deleted here, or no longer found). */
  onDeleted: () => void;
  /** Open Generate with this text as its script. */
  onOpenGenerate: (text: string) => void;
  /** The recording is in the Editor's media bin: show it there. */
  onOpenEditor: () => void;
  /** Open the Profiles form with a clip and its words filled in. */
  onMakeVoice: (draft: VoiceDraft) => void;
}) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const audio = useAudio();
  const recorder = useRecorder();
  const recordingNow = recorder.activeId === id;
  // Read through a ref: a new recording must not reload the open transcript.
  const recordingRef = useRef(recordingNow);
  recordingRef.current = recordingNow;
  const [item, setItem] = useState<Transcript | null>(null);
  const [stopping, setStopping] = useState(false);
  const [title, setTitle] = useState<string | null>(null); // null: not renaming
  const [replacing, setReplacing] = useState(false);
  // Picking lines for a script or a voice: the first click and the last one.
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState<{ from: number; to: number | null } | null>(null);
  const [sending, setSending] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const abandonTitle = useRef(false);
  const renameChosen = useRef(false); // picked in the menu, opens once it has closed

  const fail = useCallback((error: unknown) => toast((error as Error).message, "error"), [toast]);

  const load = useCallback(async () => {
    try {
      setItem(await api.getTranscript(id));
    } catch (error) {
      // A recording the backend hasn't heard of yet is not a deleted one.
      if (error instanceof ApiError && error.status === 404) {
        if (!recordingRef.current) onDeleted();
      } else fail(error);
    }
  }, [id, fail, onDeleted]);

  // `revision`: a recording started or ended.
  useEffect(() => {
    void load();
  }, [load, recorder.revision]);

  // While it is being worked on, fetch the lines as they arrive.
  const lastLine = useRef(0);
  lastLine.current = item?.segments.reduce((max, segment) => Math.max(max, segment.id), 0) ?? 0;
  const active = isActive(item);
  const pollEvery = item?.status === "recording" ? RECORDING_POLL_MS : POLL_MS;
  useEffect(() => {
    if (!active) {
      setStopping(false);
      return;
    }
    let alive = true;
    let timer = 0;
    const tick = async () => {
      try {
        const next = await api.getTranscript(id, lastLine.current);
        if (!alive) return;
        if (!isActive(next)) {
          // Done: read it whole, the audio file may have moved too.
          await load();
          onChanged();
          return;
        }
        setItem((current) => merge(current, next));
      } catch {
        /* the status bar reports an unreachable backend */
      }
      if (alive) timer = window.setTimeout(tick, pollEvery);
    };
    timer = window.setTimeout(tick, pollEvery);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [active, pollEvery, id, load, onChanged]);

  // While recording, follow the text as long as the reader is at its end.
  const atEnd = useRef(true);
  const partials = item?.status === "recording" ? item.partials : NO_PARTIALS;
  const partialText = partials.map((partial) => partial.text).join("\n");
  const lineCount = item?.segments.length ?? 0;
  useEffect(() => {
    const view = scroller.current;
    if (view && item?.status === "recording" && atEnd.current) view.scrollTop = view.scrollHeight;
  }, [item?.status, lineCount, partialText]);

  // ---- playback ------------------------------------------------------------
  const trackId = `transcript:${id}`;
  const current = audio.track?.id === trackId;
  const track = item?.audio_path ? { id: trackId, path: item.audio_path, title: item.title } : null;
  const segments = item?.segments ?? [];

  let activeIndex = -1;
  if (current) {
    for (let i = 0; i < segments.length && segments[i].start <= audio.time + 0.05; i += 1) {
      activeIndex = i;
    }
    // A long pause after a line: nothing is being said.
    if (activeIndex >= 0 && audio.time > segments[activeIndex].end + 1.5) activeIndex = -1;
  }
  let activeWord = -1;
  const words = segments[activeIndex]?.words;
  if (words) {
    for (let i = 0; i < words.length && words[i][0] <= audio.time + 0.05; i += 1) activeWord = i;
  }

  // Keep the spoken line in view while it plays.
  const activeId = segments[activeIndex]?.id;
  useEffect(() => {
    if (activeId === undefined || !audio.playing) return;
    scroller.current?.querySelector(`[data-line="${activeId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeId, audio.playing]);

  // Stable callbacks, so the memoized lines don't redraw on every player tick.
  const playRef = useRef((_seconds: number) => {});
  playRef.current = (seconds) => {
    if (track) audio.playAt(track, seconds);
  };
  const onPlay = useCallback((seconds: number) => playRef.current(seconds), []);

  // A first click starts a pick, a second ends it, a third starts a new one.
  const onPick = useCallback((segmentId: number) => {
    setPick((now) => (now && now.to === null ? { from: now.from, to: segmentId } : { from: segmentId, to: null }));
  }, []);

  // The picked lines: those between the two clicks that the first line's speaker said.
  // (In a meeting the other side's lines in between are not part of that voice.)
  const { picked, others } = useMemo(() => {
    const none = { picked: [] as typeof segments, others: false };
    if (!pick) return none;
    const first = segments.findIndex((segment) => segment.id === pick.from);
    const last = pick.to === null ? first : segments.findIndex((segment) => segment.id === pick.to);
    if (first < 0 || last < 0) return none;
    const between = segments
      .slice(Math.min(first, last), Math.max(first, last) + 1)
      .filter((segment) => segment.text);
    const own = between.filter((segment) => segment.channel === segments[first].channel);
    return { picked: own, others: own.length < between.length };
  }, [pick, segments]);
  const pickedIds = useMemo(() => new Set(picked.map((segment) => segment.id)), [picked]);
  const pickedSeconds = picked.length ? picked[picked.length - 1].end - picked[0].start : 0;

  const onSave = useCallback(
    async (segmentId: number, text: string) => {
      try {
        const saved = await api.editTranscriptLine(id, segmentId, text);
        setItem((now) =>
          now && {
            ...now,
            edited: now.edited || saved.edited,
            segments: now.segments.map((segment) => (segment.id === segmentId ? saved : segment)),
          },
        );
        onChanged();
      } catch (error) {
        fail(error);
      }
    },
    [id, fail, onChanged],
  );

  // ---- actions ---------------------------------------------------------------
  function startRename() {
    abandonTitle.current = false;
    setTitle(item?.title ?? "");
  }

  async function saveTitle() {
    const next = title?.trim();
    setTitle(null);
    if (abandonTitle.current || !next || next === item?.title) return;
    try {
      setItem(await api.renameTranscript(id, next));
      onChanged();
    } catch (error) {
      fail(error);
    }
  }

  async function remove() {
    const ok = await confirm({
      title: t("transcribe.delete.title", { title: item?.title ?? "" }),
      description: t("transcribe.delete.body"),
      confirmLabel: t("common.delete"),
      destructive: true,
    });
    if (!ok) return;
    if (current) audio.stop(); // an open file can't be deleted
    try {
      await api.deleteTranscript(id);
      onDeleted();
    } catch (error) {
      fail(error);
    }
  }

  // Live text is quick and rough; Whisper can go over the recording afterwards.
  const improvable =
    item?.source !== "file" && item?.status === "completed" && !!item.model_id?.startsWith("parakeet");

  async function retranscribe() {
    if (segments.length) {
      const ok = await confirm({
        title: improvable ? t("transcribe.improve.title") : t("transcribe.again.title"),
        description: item?.edited ? t("transcribe.again.edited") : t("transcribe.again.body"),
        confirmLabel: improvable ? t("transcribe.improve") : t("transcribe.again"),
        destructive: item?.edited,
      });
      if (!ok) return;
    }
    if (current) audio.stop();
    try {
      setItem(await api.retranscribe(id));
      onChanged();
    } catch (error) {
      fail(error);
    }
  }

  async function recover() {
    try {
      await api.finishRecording(id);
      await load();
      onChanged();
    } catch (error) {
      fail(error);
    }
  }

  async function cancel() {
    setStopping(true);
    try {
      setItem(await api.cancelTranscript(id));
      onChanged();
    } catch (error) {
      setStopping(false);
      fail(error);
    }
  }

  function stopPicking() {
    setPicking(false);
    setPick(null);
  }

  // Escape leaves the picking, like it leaves a line being edited.
  useEffect(() => {
    if (!picking) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") stopPicking();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking]);

  /** The text of these lines becomes a script in Generate. */
  function sendScript(lines: typeof segments) {
    const text = lines
      .map((segment) => segment.text)
      .filter(Boolean)
      .join(" ");
    if (text.length > SCRIPT_MAX_CHARS) {
      toast(t("transcribe.send.script.tooLong", { count: text.length, max: SCRIPT_MAX_CHARS }), "error");
      return;
    }
    stopPicking();
    onOpenGenerate(text);
  }

  async function sendToEditor() {
    try {
      await api.transcriptToAsset(id);
      toast(t("transcribe.send.editor.done", { title: item?.title ?? "" }), "success");
      onOpenEditor();
    } catch (error) {
      fail(error);
    }
  }

  /** The picked stretch of one speaker becomes the sample of a new voice. */
  async function makeVoice() {
    if (!picked.length) return;
    setSending(true);
    try {
      const blob = await api.transcriptVoiceSample(id, {
        channel: picked[0].channel,
        start: picked[0].start,
        end: picked[picked.length - 1].end,
      });
      const sample = new File([blob], `${(item?.title ?? "").slice(0, 60) || "voice"}.wav`, {
        type: "audio/wav",
      });
      const text = picked.map((segment) => segment.text).join(" ");
      stopPicking();
      onMakeVoice({ sample, text, language: item?.language ?? null });
    } catch (error) {
      fail(error);
    } finally {
      setSending(false);
    }
  }

  async function copy(timed: boolean) {
    const text = segments
      .filter((segment) => segment.text)
      .map((segment) => {
        const who = segment.channel ? `${t(SPEAKER[segment.channel])}: ` : "";
        return timed ? `[${formatDuration(segment.start)}] ${who}${segment.text}` : `${who}${segment.text}`;
      })
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast(t("library.copied"), "success");
    } catch {
      toast(t("library.copyFailed"), "error");
    }
  }

  async function exportAs(format: TranscriptFormat) {
    try {
      const { path } = await api.exportTranscript(id, format, {
        me: t(SPEAKER.me),
        others: t(SPEAKER.others),
      });
      toast(t("transcribe.exported", { name: path.split(/[\\/]/).pop() ?? path }), "success");
      await api.reveal(path);
    } catch (error) {
      fail(error);
    }
  }

  if (!item) return null;

  const percent = Math.floor((item.progress ?? 0) * 100);
  const recording = item.status === "recording";
  const finishing = recording && !recordingNow && (item.live || recorder.finishing.has(id));
  const interrupted = recording && !recordingNow && !finishing;
  const canRetry = !active && !!item.audio_path;
  const hasText = segments.some((segment) => segment.text);
  const meta = [
    formatWhen(item.created_at),
    item.duration_seconds != null ? formatDuration(item.duration_seconds) : null,
    item.language ? languageName(item.language) : null,
    item.edited ? t("transcribe.edited") : null,
  ].filter(Boolean);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <div className="min-w-0 flex-1">
          {title !== null ? (
            <Input
              autoFocus
              value={title}
              maxLength={200}
              aria-label={t("transcribe.titleField")}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={saveTitle}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === "Escape") {
                  event.preventDefault();
                  abandonTitle.current = event.key === "Escape";
                  event.currentTarget.blur();
                }
              }}
              className="h-7 text-[13.5px] font-semibold"
            />
          ) : (
            <h2
              onDoubleClick={startRename}
              title={item.title}
              className="vc-heading truncate text-[14px] font-semibold text-foreground"
            >
              {item.title}
            </h2>
          )}
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{meta.join(" · ")}</p>
        </div>

        <IconButton
          label={t("transcribe.replace.button")}
          active={replacing}
          disabled={!hasText}
          onClick={() => setReplacing((open) => !open)}
        >
          <Replace className="size-3.5" />
        </IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("library.moreActions")}
              className="text-muted-foreground hover:text-foreground"
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          {/* The title field can only take the focus once the menu has let go of it. */}
          <DropdownMenuContent
            align="end"
            onCloseAutoFocus={(event) => {
              if (!renameChosen.current) return;
              renameChosen.current = false;
              event.preventDefault();
              startRename();
            }}
          >
            <DropdownMenuItem onSelect={() => (renameChosen.current = true)}>
              <Pencil /> {t("transcribe.rename")}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canRetry} onSelect={() => void retranscribe()}>
              <RotateCcw /> {t("transcribe.again")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={recordingNow} onSelect={() => void remove()}>
              <TrashIcon /> {t("common.delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {replacing && (
        <FindReplace
          id={id}
          onDone={(next) => {
            setItem(next);
            onChanged();
          }}
          onError={fail}
        />
      )}

      <div className="space-y-2 px-4 empty:hidden [&>*:first-child]:mt-3">
        {recordingNow && <RecordingBar />}
        {finishing && (
          <div className="space-y-1.5 rounded-md border border-border bg-secondary/50 px-3 py-2">
            <p className="text-xs text-ink-200">{t("transcribe.record.finishing")}</p>
            <div className="vc-indeterminate-bar h-1 rounded-full" />
          </div>
        )}
        {interrupted && (
          <Notice
            tone="warn"
            action={
              <Button size="xs" variant="secondary" onClick={() => void recover()}>
                {t("transcribe.record.recover")}
              </Button>
            }
          >
            {t("transcribe.record.interrupted")}
          </Notice>
        )}
        {active && !recording && (
          <div className="flex items-center gap-3 rounded-md border border-border bg-secondary/50 px-3 py-2">
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="text-xs text-ink-200">
                {stopping
                  ? t("transcribe.stopping")
                  : item.status === "queued"
                    ? t("transcribe.queued")
                    : percent > 0
                      ? t("transcribe.progress", { percent })
                      : t("transcribe.preparing")}
              </p>
              {item.status === "processing" &&
                (percent > 0 ? (
                  <Progress value={percent} className="h-1" />
                ) : (
                  <div className="vc-indeterminate-bar h-1 rounded-full" />
                ))}
            </div>
            <Button size="xs" variant="secondary" disabled={stopping} onClick={() => void cancel()}>
              {t("transcribe.cancel")}
            </Button>
          </div>
        )}
        {item.status === "failed" && (
          <Notice tone="bad" action={canRetry && <RetryButton onClick={retranscribe} />}>
            {item.error}
          </Notice>
        )}
        {item.status === "cancelled" && (
          <Notice tone="info" action={canRetry && <RetryButton onClick={retranscribe} />}>
            {t("transcribe.cancelled")}
          </Notice>
        )}
        {item.warning && <Notice tone="warn">{item.warning}</Notice>}
        {!active && !item.audio_path && !!item.duration_seconds && (
          <Notice tone="info">{t("transcribe.noAudio")}</Notice>
        )}
      </div>

      <div
        ref={scroller}
        onScroll={(event) => {
          const view = event.currentTarget;
          atEnd.current = view.scrollHeight - view.scrollTop - view.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
      >
        {item.status === "completed" && segments.length === 0 ? (
          <Empty
            className="h-full"
            icon={<AudioLines className="size-5" />}
            title={t("transcribe.noSpeech")}
          >
            {item.source === "file" ? t("transcribe.noSpeech.body") : t("transcribe.noSpeech.recording")}
          </Empty>
        ) : (
          segments.map((segment, index) => (
            <TranscriptLine
              key={segment.id}
              segment={segment}
              active={index === activeIndex}
              activeWord={index === activeIndex ? activeWord : -1}
              playable={!!item.audio_path}
              picking={picking}
              picked={pickedIds.has(segment.id)}
              onPlay={onPlay}
              onPick={onPick}
              onSave={onSave}
            />
          ))
        )}
        {partials.map((partial) => (
          <p
            key={partial.channel ?? "single"}
            data-partial
            className="flex gap-3 px-2 py-1.5 text-[13px] leading-relaxed text-muted-foreground italic"
          >
            {/* Lines are [time] [speaker] [text]; keep the columns of the lines above. */}
            <span className="w-12 shrink-0" />
            {partial.channel && <SpeakerTag channel={partial.channel} />}
            <span>{partial.text}</span>
          </p>
        ))}
        {recordingNow && recorder.liveText && partials.length === 0 && segments.length === 0 && (
          <p className="px-3 py-1.5 text-xs text-muted-foreground">{t("transcribe.record.listening")}</p>
        )}
        {recordingNow && !recorder.liveText && (
          <p className="px-3 py-1.5 text-xs text-muted-foreground">{t("transcribe.record.later")}</p>
        )}
      </div>

      {picking && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border bg-(--vc-primary-soft)/40 px-4 py-2">
          <p className="min-w-0 flex-1 basis-56 text-xs text-ink-200">
            {picked.length === 0
              ? t("transcribe.pick.hint", { min: SAMPLE_MIN_SECONDS, max: SAMPLE_MAX_SECONDS })
              : [
                  t("transcribe.pick.summary", { count: picked.length, seconds: Math.round(pickedSeconds) }),
                  others ? t("transcribe.pick.others") : null,
                  !item.audio_path
                    ? t("transcribe.pick.noAudio")
                    : pickedSeconds < SAMPLE_MIN_SECONDS
                      ? t("transcribe.pick.tooShort", { min: SAMPLE_MIN_SECONDS })
                      : pickedSeconds > SAMPLE_MAX_SECONDS
                        ? t("transcribe.pick.tooLong", { max: SAMPLE_MAX_SECONDS })
                        : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
          </p>
          <Button size="xs" variant="secondary" disabled={!picked.length} onClick={() => sendScript(picked)}>
            {t("transcribe.pick.script")}
          </Button>
          <Button
            size="xs"
            disabled={
              sending ||
              !item.audio_path ||
              pickedSeconds < SAMPLE_MIN_SECONDS ||
              pickedSeconds > SAMPLE_MAX_SECONDS
            }
            onClick={() => void makeVoice()}
          >
            {t("transcribe.pick.voice")}
          </Button>
          <Button size="xs" variant="ghost" onClick={stopPicking}>
            {t("common.cancel")}
          </Button>
        </div>
      )}

      <div className="flex shrink-0 items-center gap-2 border-t border-border bg-card/60 px-4 py-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={!track}
          onClick={() => track && audio.play(track)}
        >
          {current && audio.playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          {current && audio.playing ? t("player.pause") : t("player.play")}
        </Button>
        {/* Kept on the left: toasts appear bottom right and would cover these. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="secondary" disabled={!hasText}>
              <Copy className="size-3.5" /> {t("transcribe.copy")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={() => void copy(false)}>{t("transcribe.copy.plain")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void copy(true)}>{t("transcribe.copy.timed")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="secondary" disabled={!hasText || active}>
              <DownloadIcon /> {t("transcribe.export")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {FORMATS.map((format) => (
              <DropdownMenuItem key={format} onSelect={() => void exportAs(format)}>
                {t(`transcribe.export.${format}`)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="secondary" disabled={!hasText || active}>
              <Send className="size-3.5" /> {t("transcribe.send")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={() => sendScript(segments)}>{t("transcribe.send.script")}</DropdownMenuItem>
            <DropdownMenuItem disabled={!item.audio_path} onSelect={() => void sendToEditor()}>
              {t("transcribe.send.editor")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setPicking(true)}>{t("transcribe.send.pick")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {improvable && item.audio_path && (
          <Button size="sm" variant="secondary" onClick={() => void retranscribe()}>
            <Sparkles className="size-3.5" /> {t("transcribe.improve")}
          </Button>
        )}
      </div>
    </div>
  );
}

function RetryButton({ onClick }: { onClick: () => Promise<void> }) {
  const t = useT();
  return (
    <Button size="xs" variant="secondary" onClick={() => void onClick()}>
      {t("transcribe.retry")}
    </Button>
  );
}

function FindReplace({
  id,
  onDone,
  onError,
}: {
  id: string;
  onDone: (next: Transcript) => void;
  onError: (error: unknown) => void;
}) {
  const t = useT();
  const toast = useToast();
  const [find, setFind] = useState("");
  const [replacement, setReplacement] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!find) return;
    setBusy(true);
    try {
      const result = await api.replaceInTranscript(id, {
        find,
        replace: replacement,
        match_case: matchCase,
      });
      onDone(result.transcript);
      toast(t("transcribe.replace.done", { count: result.replaced }), "success");
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 border-b border-border bg-card/60 px-4 py-2">
      <Input
        autoFocus
        value={find}
        maxLength={200}
        onChange={(event) => setFind(event.target.value)}
        placeholder={t("transcribe.replace.find")}
        aria-label={t("transcribe.replace.find")}
        className="h-7 w-44 text-xs"
      />
      <Input
        value={replacement}
        maxLength={200}
        onChange={(event) => setReplacement(event.target.value)}
        placeholder={t("transcribe.replace.with")}
        aria-label={t("transcribe.replace.with")}
        className="h-7 w-44 text-xs"
      />
      <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Checkbox checked={matchCase} onCheckedChange={(value) => setMatchCase(value === true)} />
        {t("transcribe.replace.matchCase")}
      </label>
      <Button type="submit" size="xs" disabled={busy || !find}>
        {t("transcribe.replace.all")}
      </Button>
    </form>
  );
}
