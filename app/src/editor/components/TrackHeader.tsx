import type { EditorTrack } from "../../lib/types";
import { cx } from "../../components/common";
import { Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { useEditor } from "../store";
import * as ops from "../ops";
import { HEADER_WIDTH, TRACK_COLOR } from "../constants";
import { useT } from "@/i18n";

/**
 * One track's channel strip: name + mute/solo/delete, a gain fader with its
 * value, and the ducking control. It sits in the pinned left column of the
 * timeline, one row per lane.
 */
export function TrackHeader({ track, otherTracks }: { track: EditorTrack; otherTracks: EditorTrack[] }) {
  const t = useT();
  const editor = useEditor();
  const data = editor.state.data;
  const selectedClipId = [...editor.state.selection.clipIds][0];
  const selectedClip = data.clips.find((c) => c.id === selectedClipId);
  // "Active" = the track a clip is selected on, or the track itself is
  // selected (its header was clicked) — the only visual cue for which track
  // the Inspector is currently editing.
  const isActive = selectedClip ? selectedClip.track_id === track.id : editor.state.selection.trackId === track.id;

  function patch(next: Partial<EditorTrack>, coalesce?: string) {
    editor.apply(ops.updateTrack(data, track.id, next), { coalesce });
  }

  const duckAgainst = track.duck.against_track_ids[0] ?? "";
  const gain = track.gain_db;

  return (
    <div
      className={cx(
        "relative flex h-full flex-col justify-between border-b border-r border-border px-2.5 py-1.5 transition-colors",
        isActive ? "bg-secondary/90" : "bg-card/85 hover:bg-card",
      )}
      style={{ width: HEADER_WIDTH }}
      onClick={() => editor.select({ clipIds: new Set(), trackId: track.id })}
    >
      <span
        aria-hidden="true"
        className="absolute top-0 bottom-0 left-0 w-[3px]"
        style={{ backgroundColor: TRACK_COLOR[track.kind] }}
      />

      {/* name + mute / solo / delete */}
      <div className="flex items-center gap-1 pl-1">
        <input
          value={track.name}
          onChange={(e) => patch({ name: e.target.value }, `track:${track.id}:name`)}
          onClick={(e) => e.stopPropagation()}
          aria-label={t("trackHeader.name")}
          className="min-w-0 flex-1 truncate rounded-xs bg-transparent text-[11.5px] font-semibold text-foreground focus:bg-(--vc-well) focus:px-1 focus:outline-none"
        />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            patch({ mute: !track.mute });
          }}
          title={t("trackHeader.mute")}
          className={cx(
            "h-[18px] w-[18px] shrink-0 rounded-[3px] border font-mono text-[9.5px] font-bold transition-colors",
            track.mute
              ? "border-warning bg-warning text-black"
              : "border-border bg-ink-800 text-muted-foreground hover:text-foreground",
          )}
        >
          M
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            patch({ solo: !track.solo });
          }}
          title={t("trackHeader.solo")}
          className={cx(
            "h-[18px] w-[18px] shrink-0 rounded-[3px] border font-mono text-[9.5px] font-bold transition-colors",
            track.solo
              ? "border-pulse-green bg-pulse-green text-black"
              : "border-border bg-ink-800 text-muted-foreground hover:text-foreground",
          )}
        >
          S
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            editor.apply(ops.removeTrack(data, track.id));
          }}
          title={t("trackHeader.delete")}
          aria-label={t("trackHeader.delete")}
          className="p-0.5 text-muted-foreground/60 transition-colors hover:text-destructive"
        >
          <Trash2 className="size-3" />
        </button>
      </div>

      {/* gain */}
      <div className="flex items-center gap-1.5 pl-1" onClick={(e) => e.stopPropagation()}>
        <input
          type="range"
          min={-60}
          max={12}
          step={0.5}
          value={gain}
          onChange={(e) => patch({ gain_db: Number(e.target.value) }, `track:${track.id}:gain`)}
          className="vc-slider min-w-0 flex-1"
          title={t("trackHeader.gain", { db: gain })}
        />
        <span className="w-10 shrink-0 text-right font-mono text-[9.5px] tabular-nums text-muted-foreground">
          {gain > 0 ? `+${gain}` : gain} dB
        </span>
      </div>

      {/* ducking */}
      {otherTracks.length > 0 && (
        <div className="flex items-center gap-1.5 pl-1 text-[10px]" onClick={(e) => e.stopPropagation()}>
          <Switch
            size="sm"
            className="data-[state=unchecked]:bg-ink-700"
            checked={track.duck.enabled}
            aria-label={t("trackHeader.duck")}
            onCheckedChange={(on) =>
              editor.apply(
                ops.updateDuck(data, track.id, {
                  enabled: on,
                  against_track_ids: track.duck.against_track_ids.length
                    ? track.duck.against_track_ids
                    : [otherTracks[0].id],
                }),
              )
            }
          />
          {track.duck.enabled ? (
            <select
              aria-label={t("trackHeader.duck")}
              value={duckAgainst}
              onChange={(e) =>
                editor.apply(ops.updateDuck(data, track.id, { against_track_ids: [e.target.value] }))
              }
              className="min-w-0 flex-1 truncate rounded-xs border border-border bg-(--vc-well) px-1 py-0.5 text-[9.5px] text-ink-200"
            >
              {otherTracks.map((other) => (
                <option key={other.id} value={other.id} className="bg-popover">
                  {t("trackHeader.duckUnder", { name: other.name })}
                </option>
              ))}
            </select>
          ) : (
            <span className="truncate text-muted-foreground">{t("trackHeader.duckIdle")}</span>
          )}
        </div>
      )}
    </div>
  );
}
