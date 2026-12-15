import { Fragment, memo, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import type { TranscriptSegment } from "../../lib/types";
import { formatDuration } from "../../lib/format";
import { IconButton } from "../common";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useT, type MessageKey } from "@/i18n";

/** Who a line of a two-channel recording belongs to. */
export const SPEAKER = {
  me: "transcribe.speaker.me",
  others: "transcribe.speaker.others",
} as const satisfies Record<"me" | "others", MessageKey>;

/** The label in front of a line: you, or the other side. */
export function SpeakerTag({ channel }: { channel: "me" | "others" }) {
  const t = useT();
  return (
    <span
      className={cn(
        "mt-[3px] w-14 shrink-0 text-[10.5px] font-semibold uppercase tracking-wide not-italic",
        channel === "me" ? "text-primary" : "text-muted-foreground",
      )}
    >
      {t(SPEAKER[channel])}
    </span>
  );
}

/**
 * One line of a transcript: its time, its text, and in-place editing.
 *
 * A click on the time or on a word plays from there; a double click (or the
 * pencil) edits. Memoized, because the player ticks several times a second and a
 * long recording has thousands of lines — only the active one has to redraw.
 */
export const TranscriptLine = memo(function TranscriptLine({
  segment,
  active,
  activeWord,
  playable,
  picking,
  picked,
  onPlay,
  onPick,
  onSave,
}: {
  segment: TranscriptSegment;
  active: boolean;
  /** Index into `segment.words` of the word being spoken, or -1. */
  activeWord: number;
  playable: boolean;
  /** Lines are being picked (for a script or a voice): a click picks instead of playing. */
  picking: boolean;
  picked: boolean;
  onPlay: (seconds: number) => void;
  onPick: (id: number) => void;
  onSave: (id: number, text: string) => void;
}) {
  const t = useT();
  // null while the line isn't being edited.
  const [draft, setDraft] = useState<string | null>(null);
  const abandoned = useRef(false);
  const time = formatDuration(segment.start);

  function play(seconds: number) {
    // Dragging over the text to select it must not start playback.
    if (!picking && playable && !window.getSelection()?.toString()) onPlay(seconds);
  }

  function edit() {
    abandoned.current = false;
    setDraft(segment.text);
  }

  // Every way out of the field goes through its blur, so a line is saved once.
  function commit() {
    if (draft !== null && !abandoned.current && draft.trim() !== segment.text) {
      onSave(segment.id, draft);
    }
    setDraft(null);
  }

  return (
    <div
      data-line={segment.id}
      onClick={picking ? () => onPick(segment.id) : undefined}
      aria-selected={picking ? picked : undefined}
      className={cn(
        "group flex items-start gap-3 rounded-md border-l-2 px-2 py-1.5 transition-colors",
        picking && "cursor-pointer select-none",
        picked
          ? "border-primary bg-(--vc-primary-soft)"
          : cn("border-transparent", active ? "bg-(--vc-primary-soft)/45" : "hover:bg-accent/30"),
      )}
    >
      <button
        type="button"
        disabled={!playable}
        onClick={(event) => {
          event.stopPropagation(); // listening to a line must not pick it
          onPlay(segment.start);
        }}
        aria-label={t("transcribe.playFrom", { time })}
        className={cn(
          "mt-[3px] w-12 shrink-0 text-right font-mono text-[10.5px] tabular-nums",
          active ? "text-primary" : "text-muted-foreground",
          playable && "hover:text-primary",
        )}
      >
        {time}
      </button>

      {segment.channel && <SpeakerTag channel={segment.channel} />}

      <div className="min-w-0 flex-1">
        {draft !== null ? (
          <Textarea
            autoFocus
            rows={1}
            value={draft}
            aria-label={t("transcribe.lineField")}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "Escape") {
                event.preventDefault();
                abandoned.current = event.key === "Escape";
                event.currentTarget.blur();
              }
            }}
            className="min-h-8 text-[13px] leading-relaxed"
          />
        ) : (
          <p
            onDoubleClick={picking ? undefined : edit}
            className={cn(
              "text-[13px] leading-relaxed text-foreground",
              !picking && "selectable-text",
            )}
          >
            {segment.words ? (
              segment.words.map(([start, , word], index) => (
                <Fragment key={index}>
                  {index > 0 && word.startsWith(" ") ? " " : ""}
                  <span
                    onClick={() => play(start)}
                    className={cn(
                      "rounded-xs",
                      playable && "cursor-pointer hover:bg-accent",
                      index === activeWord && "bg-(--vc-primary-soft) text-primary",
                    )}
                  >
                    {word.trim()}
                  </span>
                </Fragment>
              ))
            ) : (
              <span onClick={() => play(segment.start)} className={cn(playable && "cursor-pointer")}>
                {segment.text || "—"}
              </span>
            )}
            {segment.edited && (
              <span className="ml-2 align-middle text-[10px] text-muted-foreground">
                {t("transcribe.edited")}
              </span>
            )}
          </p>
        )}
      </div>

      <IconButton
        label={t("transcribe.editLine")}
        size="icon-xs"
        className={cn(
          "shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
          (draft !== null || picking) && "invisible",
        )}
        onClick={edit}
      >
        <Pencil className="size-3" />
      </IconButton>
    </div>
  );
});
