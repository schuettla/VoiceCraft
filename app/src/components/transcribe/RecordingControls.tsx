/** What shows a recording: the level meter, the bar over its transcript and the
 * indicator in the status bar. */

import { Mic, Monitor, Pause, Play, Square } from "lucide-react";
import { captureApi } from "../../lib/tauri";
import { formatDuration } from "../../lib/format";
import { Notice } from "../common";
import { hasMic, useLevels, useRecorder } from "./recorder";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

/** Quietest level the meter shows. */
const FLOOR_DB = -60;

/** The input level as a bar, in decibels: speech peaks at a few percent of full
 * scale, which would hardly show on a linear one. */
export function LevelMeter({
  level,
  label,
  className,
}: {
  level: number;
  /** What it measures, for screen readers. */
  label?: string;
  className?: string;
}) {
  const t = useT();
  const db = level > 0 ? 20 * Math.log10(level) : FLOOR_DB;
  const percent = Math.round(Math.min(1, Math.max(0, 1 - db / FLOOR_DB)) * 100);
  return (
    <div
      role="meter"
      aria-label={label ?? t("transcribe.record.level")}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn("h-1.5 overflow-hidden rounded-full bg-secondary", className)}
    >
      <div
        className="h-full rounded-full bg-pulse-green transition-[width] duration-100"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

function RecordingDot({ paused }: { paused: boolean }) {
  return (
    <span
      className={cn(
        "size-2 shrink-0 rounded-full",
        paused ? "bg-muted-foreground" : "animate-pulse bg-destructive",
      )}
    />
  );
}

export function MicSettingsButton() {
  const t = useT();
  return (
    <Button size="xs" variant="secondary" onClick={() => void captureApi.openMicSettings()}>
      {t("transcribe.record.micSettings")}
    </Button>
  );
}

/** Elapsed time, level, Pause / Resume and Stop, above the transcript being recorded. */
export function RecordingBar() {
  const t = useT();
  const { paused, device, source, pause, resume, stop } = useRecorder();
  const { seconds, mic, system, silent } = useLevels();
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-secondary/50 px-3 py-2">
        <RecordingDot paused={paused} />
        <span className="text-xs font-medium text-foreground">
          {paused ? t("transcribe.record.paused") : t("transcribe.record.running")}
        </span>
        <span className="font-mono text-xs tabular-nums text-ink-200">{formatDuration(Math.floor(seconds))}</span>
        <div className="flex min-w-32 flex-1 items-center gap-3" title={device}>
          {hasMic(source) && (
            <div className="flex flex-1 items-center gap-2">
              <Mic className="size-3.5 shrink-0 text-muted-foreground" />
              <LevelMeter level={mic} label={t("transcribe.record.level.mic")} className="flex-1" />
            </div>
          )}
          {source !== "mic" && (
            <div className="flex flex-1 items-center gap-2">
              <Monitor className="size-3.5 shrink-0 text-muted-foreground" />
              <LevelMeter level={system} label={t("transcribe.record.level.system")} className="flex-1" />
            </div>
          )}
        </div>
        <Button size="xs" variant="secondary" onClick={paused ? resume : pause}>
          {paused ? <Play className="size-3" /> : <Pause className="size-3" />}
          {paused ? t("transcribe.record.resume") : t("transcribe.record.pause")}
        </Button>
        <Button size="xs" variant="destructive" onClick={stop}>
          <Square className="size-3" />
          {t("transcribe.record.stop")}
        </Button>
      </div>
      {silent && (
        <Notice tone="warn" action={<MicSettingsButton />}>
          {t("transcribe.record.silent")}
        </Notice>
      )}
    </>
  );
}

/** In the status bar on every view while something is being recorded. */
export function RecordingIndicator({ onOpen }: { onOpen: (id: string) => void }) {
  const t = useT();
  const { activeId, paused } = useRecorder();
  const { seconds } = useLevels();
  if (!activeId) return null;
  return (
    <button
      type="button"
      onClick={() => onOpen(activeId)}
      className="flex h-5 shrink-0 items-center gap-1.5 rounded px-1.5 font-medium text-foreground hover:bg-accent"
    >
      <RecordingDot paused={paused} />
      {paused ? t("transcribe.record.paused") : t("transcribe.record.running")}
      <span className="font-mono tabular-nums">{formatDuration(Math.floor(seconds))}</span>
    </button>
  );
}
