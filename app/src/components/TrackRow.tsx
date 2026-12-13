import { useRef, type ReactNode } from "react";
import { AlertCircle, Clock, Play } from "lucide-react";
import { useAudio, type Track } from "./AudioPlayer";
import { PeakStrip } from "./PeakStrip";
import { SpinnerIcon, WaveIcon } from "./icons";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

/* One take as a studio card: play toggle · kind glyph, title and meta ·
 * trailing actions, with the waveform, progress or error underneath. Used by
 * the Generate session, the editor's media bin and anywhere a single clip is
 * listed. Stack rows with `space-y-2`. */

export type RowStatus = "queued" | "processing" | "failed";

/** The "playing" glyph: four bars that dance while the clip runs. */
function EqBars({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex h-3.5 items-end gap-[2px]", className)} aria-hidden="true">
      <span className="vc-eq-1 h-full w-[2px] bg-current" />
      <span className="vc-eq-2 h-full w-[2px] bg-current" />
      <span className="vc-eq-3 h-full w-[2px] bg-current" />
      <span className="vc-eq-4 h-full w-[2px] bg-current" />
    </span>
  );
}

export function TrackRow({
  track,
  title,
  meta,
  leading,
  badge,
  actions,
  detail,
  busy,
  status,
  waveColor,
  selected,
  onSelectedChange,
  onClick,
  variant = "card",
}: {
  /** Omit for a row with no playable audio (a processing job, a preset voice). */
  track?: Track;
  /** Title to show when there is no playable track. */
  title?: string;
  meta?: ReactNode;
  /** Small marker before the title (the kind of audio: voice, music, effect). */
  leading?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  /** Rendered below the row, aligned past the play button. */
  detail?: ReactNode;
  busy?: boolean;
  /** A job that has no audio (yet): shapes the indicator and the card. */
  status?: RowStatus;
  /** Colour of the played part of the waveform. */
  waveColor?: string;
  selected?: boolean;
  /** `range` is true when the box was shift-clicked (extend the selection). */
  onSelectedChange?: (next: boolean, range: boolean) => void;
  onClick?: () => void;
  /** `card` for the session deck; `compact` for a divided list (the media bin). */
  variant?: "card" | "compact";
}) {
  const t = useT();
  const audio = useAudio();
  // Radix reports the new value, not the click — the click handler runs first,
  // so it leaves the shift state here for onCheckedChange to read.
  const shift = useRef(false);
  const isCurrent = !!track && audio.track?.id === track.id;
  const isPlaying = isCurrent && audio.playing;
  const playable = !!track && !busy;
  const progress = isCurrent && audio.duration > 0 ? audio.time / audio.duration : 0;
  const compact = variant === "compact";
  const glyph = cn(
    "flex shrink-0 items-center justify-center border transition-colors",
    compact ? "size-6 rounded-sm" : "size-8 rounded-md",
  );
  // Everything under the top line starts where the title does.
  const indent = onSelectedChange ? "pl-[4.5rem]" : "pl-11";

  return (
    <div
      data-slot={compact ? undefined : "track-row"}
      className={cn(
        compact
          ? "group relative px-2.5 py-2 transition-colors hover:bg-accent/40"
          : "group relative rounded-md border px-3 py-2.5 transition-colors",
        !compact &&
          (selected
            ? "border-(--vc-primary-border) bg-(--vc-primary-soft)"
            : status === "processing"
              ? "border-(--vc-primary-border) bg-(--vc-primary-soft)/35"
              : status === "failed"
                ? "border-destructive/35 bg-destructive/[0.06]"
                : isCurrent
                  ? "border-(--vc-primary-border) bg-card vc-raised"
                  : "border-border/80 bg-card/70 hover:border-border hover:bg-card"),
      )}
    >
      <div className={cn("flex items-center", compact ? "gap-2" : "gap-3")}>
        {onSelectedChange && (
          <Checkbox
            checked={!!selected}
            onClick={(event) => {
              shift.current = event.shiftKey;
            }}
            onCheckedChange={(next) => onSelectedChange(next === true, shift.current)}
            aria-label={t("row.select")}
            className="shrink-0"
          />
        )}

        {status === "processing" ? (
          <span
            className={cn(glyph, "border-(--vc-primary-border) bg-(--vc-primary-soft) text-primary")}
            aria-label={t("player.working")}
          >
            <span className="inline-flex h-3.5 items-end gap-[2px]" aria-hidden="true">
              <span className="vc-eq-1 h-full w-[2px] bg-current" />
              <span className="vc-eq-2 h-full w-[2px] bg-current" />
              <span className="vc-eq-3 h-full w-[2px] bg-current" />
            </span>
          </span>
        ) : status === "queued" ? (
          <span className={cn(glyph, "border-border bg-(--vc-well) text-muted-foreground")} aria-hidden>
            <Clock className="size-3.5" />
          </span>
        ) : status === "failed" ? (
          <span className={cn(glyph, "border-destructive/35 bg-destructive/10 text-destructive")} aria-hidden>
            <AlertCircle className="size-3.5" />
          </span>
        ) : (
          <button
            type="button"
            disabled={!playable}
            onClick={() => track && audio.play(track)}
            className={cn(
              glyph,
              isCurrent
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-(--vc-well) text-foreground enabled:hover:border-primary/60 enabled:hover:text-primary disabled:text-muted-foreground",
            )}
            aria-label={isPlaying ? t("player.pause") : busy ? t("player.working") : t("player.play")}
          >
            {busy ? (
              <SpinnerIcon />
            ) : !track ? (
              <WaveIcon />
            ) : isPlaying ? (
              <EqBars />
            ) : (
              <Play className="size-3.5 translate-x-px fill-current" />
            )}
          </button>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            {leading}
            <button
              type="button"
              onClick={onClick ?? (track ? () => audio.play(track) : undefined)}
              className="min-w-0 flex-1 truncate text-left"
            >
              <span className={cn("truncate font-medium text-foreground", compact ? "text-[11.5px]" : "text-[13px]")}>
                {track?.title ?? title ?? t("row.untitled")}
              </span>
            </button>
            {badge}
          </div>
          {meta && (
            <div className="mt-0.5 truncate font-mono text-[10.5px] tabular-nums text-muted-foreground">
              {meta}
            </div>
          )}
        </div>

        {actions && (
          <div className="flex shrink-0 items-center gap-0.5 opacity-75 transition-opacity group-hover:opacity-100">
            {actions}
          </div>
        )}
      </div>

      {!compact && playable && track.source && (
        <div className={cn("mt-2 pr-1", indent)}>
          <PeakStrip source={track.source} progress={progress} height={22} color={waveColor} />
        </div>
      )}

      {status === "processing" && (
        <div className={cn("mt-2.5 space-y-1", indent)}>
          <div className="vc-indeterminate-bar h-1 w-full rounded-full" />
        </div>
      )}

      {detail && <div className={cn("mt-2", indent)}>{detail}</div>}
    </div>
  );
}
