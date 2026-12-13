import type { ReactNode } from "react";
import type { EditorTrack, TimelineClip } from "../../lib/types";
import { formatDuration } from "../../lib/format";
import { Field } from "../../components/common";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { useToast } from "../../components/Toaster";
import { api } from "../../lib/api";
import { useAudio } from "../../components/AudioPlayer";
import { useEditor } from "../store";
import { useMedia } from "../MediaContext";
import { useLayout } from "../useLayout";
import * as ops from "../ops";
import { EffectsChain } from "./EffectsChain";
import { formatNumber, useT } from "@/i18n";

/** The inspector is one continuous column: sections are divided by hairlines,
 * not wrapped in boxes. */
function InspectorSection({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3 border-b px-4 py-4">
      <div className="min-w-0">
        <h3 className="text-[13px] font-medium text-foreground">{title}</h3>
        {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}

/** A labelled slider that reports plain numbers. */
function Range({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <Field label={label}>
      <Slider
        min={min}
        max={max}
        step={step}
        value={[value]}
        onValueChange={([next]) => onChange(next)}
        className="py-1.5"
      />
    </Field>
  );
}

const oneDecimal = (n: number) => formatNumber(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const twoDecimals = (n: number) => formatNumber(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function Inspector() {
  const t = useT();
  const editor = useEditor();
  const data = editor.state.data;
  const selectedClipId = [...editor.state.selection.clipIds][0];
  const selectedClip = data.clips.find((c) => c.id === selectedClipId);
  const trackId = selectedClip?.track_id ?? editor.state.selection.trackId;
  const track = data.tracks.find((item) => item.id === trackId);

  return (
    <div className="flex h-full min-w-0 flex-col overflow-x-hidden overflow-y-auto border-l bg-background">
      {selectedClip ? (
        <ClipPanel clip={selectedClip} />
      ) : (
        <InspectorSection title={t("inspector.clip")}>
          <p className="text-xs text-muted-foreground">{t("inspector.selectClip")}</p>
        </InspectorSection>
      )}
      {track && <TrackPanel track={track} />}
      <MasterPanel />
    </div>
  );
}

function ClipPanel({ clip }: { clip: TimelineClip }) {
  const t = useT();
  const editor = useEditor();
  const media = useMedia();
  const toast = useToast();
  const audio = useAudio();
  const { bodyOffset } = useLayout().layout;
  const data = editor.state.data;
  const source = media.byKey.get(ops.sourceKey(clip.source));
  const duration = source?.duration ?? 0;
  const length = ops.clipLength(clip, duration);

  /** Sliders pass the field name so one drag collapses into one undo step. */
  function patch(next: Partial<TimelineClip>, field?: string) {
    editor.apply(ops.updateClip(data, clip.id, next), field ? { coalesce: `clip:${clip.id}:${field}` } : undefined);
  }

  async function auditionEffect() {
    try {
      const { path } = await api.previewClip(clip.id, data);
      audio.play({ id: `preview:${clip.id}`, path, title: t("inspector.previewTitle", { title: source?.title ?? t("inspector.clipFallback") }) });
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  /** Freeze this clip's effect chain into a new, reusable clip asset — the
   * source is untouched, so this is purely a shortcut for reusing an edit. */
  async function bounce() {
    try {
      const asset = await api.bounce({ clip_id: clip.id, data, name: t("inspector.bouncedName", { title: source?.title ?? t("inspector.clipFallback") }) });
      await media.refresh();
      toast(t("inspector.bounced", { name: asset.name }), "success");
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  return (
    <InspectorSection title={t("inspector.clip")} subtitle={source?.title}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2 text-xs tabular-nums text-muted-foreground">
          <span>{t("inspector.start", { time: formatDuration(clip.start) })}</span>
          <span>{t("inspector.length", { time: formatDuration(length) })}</span>
        </div>
        <Range
          label={t("inspector.gain", { value: oneDecimal(clip.gain_db) })}
          min={-60} max={24} step={0.5} value={clip.gain_db}
          onChange={(v) => patch({ gain_db: v }, "gain")}
        />
        <div className="grid grid-cols-2 gap-3">
          <Range
            label={t("inspector.fadeIn", { value: twoDecimals(clip.fade_in) })}
            min={0} max={Math.max(0.05, Math.min(10, length))} step={0.05} value={clip.fade_in}
            onChange={(v) => patch({ fade_in: v }, "fade_in")}
          />
          <Range
            label={t("inspector.fadeOut", { value: twoDecimals(clip.fade_out) })}
            min={0} max={Math.max(0.05, Math.min(10, length))} step={0.05} value={clip.fade_out}
            onChange={(v) => patch({ fade_out: v }, "fade_out")}
          />
        </div>
        <div className="flex items-center gap-2">
          <Checkbox
            id="clip-muted"
            checked={clip.muted}
            onCheckedChange={(next) => patch({ muted: next === true })}
          />
          <Label htmlFor="clip-muted" className="text-[13px] font-normal text-muted-foreground">
            {t("inspector.muted")}
          </Label>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={() => editor.apply(ops.duplicateClip(data, clip.id, duration))}
          >
            {t("inspector.duplicate")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              editor.apply(ops.splitClip(data, clip.id, editor.state.playhead - bodyOffset))
            }
          >
            {t("inspector.split")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void bounce()} title={t("inspector.bounce.tip")}>
            {t("inspector.bounce")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="text-coral-red hover:text-coral-red"
            onClick={() => {
              editor.apply(ops.removeClip(data, clip.id));
              editor.selectClip(null);
            }}
          >
            {t("common.delete")}
          </Button>
        </div>

        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("inspector.effects")}</p>
          <EffectsChain
            effects={clip.effects}
            onChange={(effects, coalesce) =>
              editor.apply(ops.setClipEffects(data, clip.id, effects), { coalesce })
            }
            onAudition={auditionEffect}
          />
        </div>
      </div>
    </InspectorSection>
  );
}

function TrackPanel({ track }: { track: EditorTrack }) {
  const t = useT();
  const editor = useEditor();
  const data = editor.state.data;

  function patch(next: Partial<EditorTrack>, field: string) {
    editor.apply(ops.updateTrack(data, track.id, next), { coalesce: `track:${track.id}:${field}` });
  }

  return (
    <InspectorSection title={t("inspector.track")} subtitle={track.name}>
      <div className="space-y-4">
        <Range
          label={t("inspector.gain", { value: oneDecimal(track.gain_db) })}
          min={-60} max={12} step={0.5} value={track.gain_db}
          onChange={(v) => patch({ gain_db: v }, "gain")}
        />
        <Range
          label={t("inspector.pan", { value: twoDecimals(track.pan) })}
          min={-1} max={1} step={0.05} value={track.pan}
          onChange={(v) => patch({ pan: v }, "pan")}
        />
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("inspector.effects")}</p>
          <EffectsChain
            effects={track.effects}
            onChange={(effects, coalesce) =>
              editor.apply(ops.setTrackEffects(data, track.id, effects), { coalesce })
            }
          />
        </div>
      </div>
    </InspectorSection>
  );
}

function MasterPanel() {
  const t = useT();
  const editor = useEditor();
  const data = editor.state.data;

  function patchLoudness(next: Partial<typeof data.master.loudness>, coalesce?: string) {
    editor.apply(
      { ...data, master: { ...data.master, loudness: { ...data.master.loudness, ...next } } },
      { coalesce },
    );
  }

  return (
    <InspectorSection title={t("inspector.master")}>
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Checkbox
            id="master-normalize"
            checked={data.master.loudness.enabled}
            onCheckedChange={(next) => patchLoudness({ enabled: next === true })}
          />
          <Label htmlFor="master-normalize" className="text-[13px] font-normal text-muted-foreground">
            {t("inspector.normalize")}
          </Label>
        </div>
        {data.master.loudness.enabled && (
          <Range
            label={t("inspector.target", { value: data.master.loudness.target_lufs.toFixed(0) })}
            min={-40} max={-8} step={1} value={data.master.loudness.target_lufs}
            onChange={(v) => patchLoudness({ target_lufs: v }, "master:lufs")}
          />
        )}
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("inspector.masterEffects")}</p>
          <EffectsChain
            effects={data.master.effects}
            onChange={(effects, coalesce) => editor.apply(ops.setMasterEffects(data, effects), { coalesce })}
          />
        </div>
      </div>
    </InspectorSection>
  );
}
