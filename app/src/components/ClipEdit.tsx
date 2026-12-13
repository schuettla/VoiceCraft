import { useEffect, useRef, useState } from "react";
import type { AudioEditMode, AudioEditRequest, AudioKind } from "../lib/types";
import { formatDuration } from "../lib/format";
import { formatNumber, t as translate, useT, type MessageKey } from "@/i18n";
import { Field, Segmented } from "./common";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";

/**
 * Starting from an existing clip instead of from nothing: a new take of it
 * (variation), a longer version (extend), or one part regenerated (replace).
 *
 * The Music and Sound FX forms own the prompt, the engine and the Generate
 * button; this file owns what is specific to editing: which clip, which of the
 * three, and their one setting each.
 */

/** The clip an edit starts from: a finished music or effect clip. */
export interface ClipSource {
  /** The generation's id. */
  id: string;
  kind: AudioKind;
  /** What it was made from; becomes the starting prompt. */
  text: string;
  seconds: number;
}

interface EditState {
  mode: AudioEditMode;
  /** Variation: 0.05–1, how far the result may move from the clip. */
  strength: number;
  /** Extend: seconds added after the clip. */
  add: number;
  /** Replace: the part to regenerate, in seconds from the clip's start. */
  region: [number, number];
}

const MIN_ADD_SECONDS = 2;
const DEFAULT_ADD_SECONDS = 10;
const STEP = 0.5;

function initialEdit(seconds: number): EditState {
  const third = Math.max(seconds / 3, STEP);
  const start = Math.floor(third / STEP) * STEP;
  const end = Math.min(seconds, Math.ceil((third * 2) / STEP) * STEP);
  return {
    mode: "variation",
    strength: 0.5,
    add: DEFAULT_ADD_SECONDS,
    region: [start, Math.max(end, start + STEP)],
  };
}

/** The most an extension may add: what fits under `limit`, in slider steps (at least the minimum). */
function extendRoom(limit: number, seconds: number): number {
  return Math.max(MIN_ADD_SECONDS, Math.floor((limit - seconds) / STEP) * STEP);
}

/** What the form sends, plus why it can't send it (null when it can). */
export interface BuiltEdit {
  edit: AudioEditRequest;
  /** The result's length: the clip's own, or the clip plus what is added. */
  duration: number;
  problem: string | null;
}

/**
 * The edit's state and the request it adds up to. `limit` is the longest clip the
 * chosen engine makes here. Safe to call without a source (everything is null).
 */
export function useClipEdit(source: ClipSource | null, limit: number) {
  const [state, setState] = useState<EditState>(() => initialEdit(source?.seconds ?? 0));
  const sourceId = source?.id;
  const seconds = source?.seconds ?? 0;
  // A different clip starts from fresh settings: the region of the last one means nothing here.
  useEffect(() => {
    setState(initialEdit(seconds));
  }, [sourceId, seconds]);

  let built: BuiltEdit | null = null;
  if (source) {
    const base = { generation_id: source.id } as const;
    const tooLong =
      source.seconds > limit
        ? translate("clip.tooLong", { length: formatDuration(source.seconds), limit: formatDuration(limit) })
        : null;
    if (state.mode === "variation") {
      built = {
        edit: { ...base, mode: "variation", strength: state.strength },
        duration: source.seconds,
        problem: tooLong,
      };
    } else if (state.mode === "replace") {
      built = {
        edit: {
          ...base,
          mode: "replace",
          start_seconds: state.region[0],
          end_seconds: Math.min(state.region[1], source.seconds),
        },
        duration: source.seconds,
        problem: tooLong,
      };
    } else {
      const room = limit - source.seconds;
      // What the slider shows is what is sent: never more than fits under the limit.
      const add = Math.min(state.add, extendRoom(limit, source.seconds));
      // Rounded up so what the backend measures never comes out a hair short of "+2 s",
      // but never past the limit itself.
      const duration = Math.min(Math.ceil((source.seconds + add) * 10) / 10, limit);
      built = {
        edit: { ...base, mode: "extend" },
        duration,
        problem:
          room < MIN_ADD_SECONDS
            ? translate("clip.alreadyLong", { limit: formatDuration(limit) })
            : null,
      };
    }
  }
  return { state, setState, built };
}

const MODE_LABEL: Record<AudioEditMode, MessageKey> = {
  variation: "clip.mode.variation",
  extend: "clip.mode.extend",
  replace: "clip.mode.replace",
};

/** The text on the Generate button for each way of editing (a message key). */
export const EDIT_BUTTON: Record<AudioEditMode, MessageKey> = {
  variation: "clip.button.variation",
  extend: "clip.button.extend",
  replace: "clip.button.replace",
};

const MODE_HINT: Record<AudioEditMode, MessageKey> = {
  variation: "clip.hint.variation",
  extend: "clip.hint.extend",
  replace: "clip.hint.replace",
};

const oneDecimal = (value: number) =>
  formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function ClipEditPanel({
  source,
  edit,
  limit,
  onClear,
}: {
  source: ClipSource;
  edit: ReturnType<typeof useClipEdit>;
  limit: number;
  onClear: () => void;
}) {
  const t = useT();
  const { state, setState, built } = edit;
  const room = extendRoom(limit, source.seconds);
  // "Start from this" is pressed in the session list; the form pane scrolls on its
  // own, so bring the panel into view.
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [source.id]);

  return (
    <div ref={panel} className="space-y-4 rounded-md border bg-card/40 px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-foreground">{t("clip.startingFrom")}</p>
          <p className="truncate text-xs text-muted-foreground">
            “{source.text}” · {formatDuration(source.seconds)}
          </p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClear}>
          {t("clip.startScratch")}
        </Button>
      </div>

      <Segmented<AudioEditMode>
        value={state.mode}
        onChange={(mode) => setState((current) => ({ ...current, mode }))}
        className="justify-self-start"
        options={(Object.keys(MODE_LABEL) as AudioEditMode[]).map((value) => ({
          value,
          label: t(MODE_LABEL[value]),
        }))}
      />
      <p className="text-xs text-muted-foreground">{t(MODE_HINT[state.mode])}</p>

      {state.mode === "variation" && (
        <Field
          label={t("clip.howMuch", { percent: Math.round(state.strength * 100) })}
          hint={t("clip.howMuch.hint")}
        >
          <Slider
            min={5}
            max={100}
            step={5}
            value={[Math.round(state.strength * 100)]}
            onValueChange={([next]) =>
              setState((current) => ({ ...current, strength: next / 100 }))
            }
            className="py-2"
          />
        </Field>
      )}

      {state.mode === "extend" && (
        <Field
          label={t("clip.add", {
            added: formatDuration(Math.min(state.add, room)),
            result: formatDuration(built?.duration ?? source.seconds),
          })}
        >
          <Slider
            min={MIN_ADD_SECONDS}
            max={room}
            step={STEP}
            value={[Math.min(state.add, room)]}
            disabled={room <= MIN_ADD_SECONDS}
            onValueChange={([next]) => setState((current) => ({ ...current, add: next }))}
            className="py-2"
          />
        </Field>
      )}

      {state.mode === "replace" && (
        <Field
          label={t("clip.replaceRange", {
            from: oneDecimal(state.region[0]),
            to: oneDecimal(state.region[1]),
            total: oneDecimal(source.seconds),
          })}
          hint={t("clip.replace.hint")}
        >
          <Slider
            min={0}
            max={Math.max(source.seconds, STEP)}
            step={0.1}
            minStepsBetweenThumbs={1}
            value={state.region}
            onValueChange={(next) =>
              setState((current) => ({ ...current, region: [next[0], next[1]] }))
            }
            className="py-2"
          />
        </Field>
      )}

      {built?.problem && <p className="text-[13px] text-coral-red">{built.problem}</p>}
    </div>
  );
}
