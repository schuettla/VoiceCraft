import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioLines, ChevronDown, Layers, Mic, Music2, RotateCcw, Sparkles, Wand2 } from "lucide-react";
import { api } from "../lib/api";
import type {
  AudioEngine,
  AudioFormat,
  Generation,
  Health,
  KittenStyle,
  Model,
  Profile,
} from "../lib/types";
import { AUDIO_FORMATS, formatBytes, formatDuration, formatWhen, truncate } from "../lib/format";
import type { ModelState } from "../lib/engines";
import { usePreferences } from "../lib/preferences";
import { useRemembered } from "../lib/remember";
import type { ClipSource } from "../components/ClipEdit";
import { KindIcon } from "../components/KindIcon";
import { LicenseChip, ModelPicker, type ModelOption } from "../components/ModelPicker";
import { MusicForm } from "../components/MusicForm";
import { SoundFxForm } from "../components/SoundFxForm";
import { useToast } from "../components/Toaster";
import { TrackRow } from "../components/TrackRow";
import { VoiceAvatar } from "../components/VoiceAvatar";

import {
  Badge,
  Empty,
  Field,
  IconButton,
  Notice,
  OptionSelect,
  PageHeader,
  Segmented,
} from "../components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatNumber, t as translate, useT, type MessageKey } from "@/i18n";
import { cn } from "@/lib/utils";
import { DownloadIcon, FolderIcon, SpinnerIcon, TrashIcon, WandIcon } from "../components/icons";

const ACTIVE: Generation["status"][] = ["queued", "processing"];

const SWITCH = ["off", "on"] as const;

/** What the page makes: speech from a script, or a prompt for music / an effect. */
const MODES = ["speech", "music", "sfx"] as const;
type Mode = (typeof MODES)[number];

const MODE_DESCRIPTION: Record<Mode, MessageKey> = {
  speech: "generate.desc.speech",
  music: "generate.desc.music",
  sfx: "generate.desc.sfx",
};

/** Something the Library or a transcript asks Generate to start from. */
export type GenerateHandoff =
  | { kind: "clip"; source: ClipSource }
  // No voice: a transcript has none, so the one already picked stays.
  | { kind: "script"; profileId?: string; text: string };

export function GeneratePage({
  health,
  onOpenModels,
  onOpenProfiles,
  onOpenTranscribe,
  handoff,
  onHandoffUsed,
}: {
  health: Health | null;
  /** Take the user to the Models page (install an engine, download weights). */
  onOpenModels: () => void;
  /** Take the user to the Profiles page (create or pick a voice). */
  onOpenProfiles: () => void;
  /** Take the user to the Transcribe page (a running transcription holds the queue). */
  onOpenTranscribe: () => void;
  handoff?: GenerateHandoff | null;
  /** Called once the hand-off has been applied, so it isn't applied twice. */
  onHandoffUsed?: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const [mode, setMode] = useRemembered<Mode>("voicecraft.generate.mode", "speech", MODES);
  const [engines, setEngines] = useState<AudioEngine[] | null>(null);
  // Every catalog entry (speech, music, sound effects): the voice form's model list
  // and the model names shown in the session list.
  const [models, setModels] = useState<Model[]>([]);
  // The model picked in the Voice form, per engine (a voice belongs to one engine).
  const [pickedModels, setPickedModels] = useState<Record<string, string>>({});
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [generations, setGenerations] = useState<Generation[]>([]);
  const [profileId, setProfileId] = useState("");
  const [text, setText] = useState("");
  const [speed, setSpeed] = useState(1);
  const [chosenStyle, setStyle] = useState<KittenStyle | null>(null);
  const [seed, setSeed] = useState("");
  const [enhanceChoice, setEnhanceChoice] = useRemembered<(typeof SWITCH)[number]>(
    "voicecraft.generate.enhance",
    "off",
    SWITCH,
  );
  const [busy, setBusy] = useState(false);
  const [voiceMenu, setVoiceMenu] = useState(false);
  // A finished clip the Music / Sound FX form starts from, when the user chose "Edit".
  const [source, setSource] = useState<ClipSource | null>(null);
  // The engines produce WAV; picking another format transcodes it with ffmpeg
  // as part of the job, so the file that lands is the one asked for.
  const preferences = usePreferences();
  const [chosenFormat, setFormat] = useState<AudioFormat | null>(null);
  const format = chosenFormat ?? preferences.default_output_format;
  const style = chosenStyle ?? preferences.default_kitten_style;
  const voiceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!handoff) return;
    if (handoff.kind === "clip") {
      setMode(handoff.source.kind);
      setSource(handoff.source);
    } else {
      setMode("speech");
      if (handoff.profileId) setProfileId(handoff.profileId);
      setText(handoff.text);
    }
    onHandoffUsed?.();
  }, [handoff, onHandoffUsed, setMode]);

  // The voice list is a popover: a click anywhere else closes it.
  useEffect(() => {
    function onDown(event: MouseEvent) {
      if (voiceRef.current && !voiceRef.current.contains(event.target as Node)) setVoiceMenu(false);
    }
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setGenerations(await api.listGenerations());
    } catch {
      /* the header's health badge already reports an unreachable backend */
    }
  }, []);

  useEffect(() => {
    api
      .listProfiles()
      .then((list) => {
        setProfiles(list);
        setProfileId((current) => current || list[0]?.id || "");
      })
      .catch((error: Error) => toast(error.message, "error"));
    void refresh();
  }, [refresh, toast]);

  // The engine list is what decides between the form and the install card, and
  // it changes on the Models page. Re-read it whenever Music or Sound FX opens.
  useEffect(() => {
    if (mode === "speech") return;
    let current = true;
    api
      .listAudioEngines()
      .then((list) => current && setEngines(list))
      .catch(() => current && setEngines([])); // an unreachable backend is shown by the header
    return () => {
      current = false;
    };
  }, [mode]);

  // Downloads and "use this one" happen on the Models page; re-read when the mode changes.
  useEffect(() => {
    let current = true;
    api
      .listModels()
      .then((data) => current && setModels(data.models))
      .catch(() => undefined); // the header's health badge already reports an unreachable backend
    return () => {
      current = false;
    };
  }, [mode]);

  const pending = useMemo(
    () => generations.some((generation) => ACTIVE.includes(generation.status)),
    [generations],
  );

  // A finished job leaves its model active (the Models page's choice follows what was
  // used), so re-read the lists once the queue drains instead of showing stale flags.
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !pending) {
      api.listModels().then((data) => setModels(data.models)).catch(() => undefined);
      if (mode !== "speech") {
        api.listAudioEngines().then(setEngines).catch(() => undefined);
      }
    }
    wasPending.current = pending;
  }, [pending, mode]);

  useEffect(() => {
    if (!pending) return;
    // Poll only while something is actually running (FR5).
    const timer = window.setInterval(refresh, 1500);
    return () => window.clearInterval(timer);
  }, [pending, refresh]);

  const queued = useCallback(
    (rows: Generation[]) => setGenerations((current) => [...rows, ...current]),
    [],
  );

  function startEdit(clip: Generation) {
    if (clip.kind === "speech" || !clip.duration_seconds) return;
    setSource({
      id: clip.id,
      kind: clip.kind,
      text: clip.text,
      seconds: clip.duration_seconds,
    });
  }

  const profile = profiles.find((item) => item.id === profileId);
  const engineStatus = health?.engines.find((item) => item.name === profile?.engine);
  const kitten = profile?.engine === "kitten";

  // The models this voice's engine can run, and the one the form will use: the pick,
  // else the engine's active model if it is ready, else the first ready one.
  const voiceModels = useMemo(
    () => models.filter((item) => item.category === "speech" && item.engine === profile?.engine),
    [models, profile?.engine],
  );
  const pickedId = profile ? pickedModels[profile.engine] : undefined;
  const voiceModel =
    voiceModels.find((item) => item.id === pickedId) ??
    voiceModels.find((item) => item.active && speechState(item) === "ready") ??
    voiceModels.find((item) => speechState(item) === "ready") ??
    voiceModels.find((item) => item.active) ??
    voiceModels[0];
  const modelState = voiceModel ? speechState(voiceModel) : "ready";
  const modelTitles = useMemo(
    () => new Map(models.map((item) => [item.id, item.title])),
    [models],
  );

  // The remembered choice only counts while the enhancer is actually there.
  const enhancer = models.find((item) => item.category === "enhance");
  const enhancerReady = !!enhancer && speechState(enhancer) === "ready";
  const enhance = enhancerReady && enhanceChoice === "on";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!profileId) return;
    setBusy(true);
    try {
      const generation = await api.generate({
        profile_id: profileId,
        text,
        speed: kitten ? 1 : speed,
        output_format: format,
        ...(voiceModel ? { model_id: voiceModel.id } : {}),
        ...(enhance ? { enhance: true } : {}),
        // Only KittenTTS 2 reads these; the backend ignores them elsewhere.
        ...(kitten ? { preset: style, ...(seed ? { seed: Number(seed) } : {}) } : {}),
      });
      setGenerations((current) => [generation, ...current]);
      toast(t("generate.queued"), "success");
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  const voiceBadge = profile && VOICE_BADGE[profile.voice_status];
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const names = useMemo(() => new Map(profiles.map((p) => [p.id, p.name])), [profiles]);
  const canGenerate = !busy && !!profileId && !!text.trim() && modelState === "ready";

  return (
    <div className="flex h-full min-w-0 flex-col">
      <PageHeader title={t("generate.title")} description={t(MODE_DESCRIPTION[mode])}>
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: "speech", label: t("generate.mode.speech"), icon: <Mic /> },
            { value: "music", label: t("generate.mode.music"), icon: <Music2 /> },
            { value: "sfx", label: t("generate.mode.sfx"), icon: <Sparkles /> },
          ]}
        />
      </PageHeader>

      {/* Two-pane studio: the form desk on the left, this session's takes on the right. */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          id="generate-top"
          className="flex w-[440px] max-w-[49%] min-w-[330px] shrink-0 flex-col border-r border-border bg-card/45"
        >
          {mode === "music" && (
            <MusicForm
              engines={engines?.filter((item) => item.kind === "music") ?? null}
              loading={engines === null}
              format={format}
              onFormat={setFormat}
              onQueued={queued}
              onOpenModels={onOpenModels}
              source={source?.kind === "music" ? source : null}
              onClearSource={() => setSource(null)}
            />
          )}

          {mode === "sfx" && (
            <SoundFxForm
              engines={engines?.filter((item) => item.kind === "sfx") ?? null}
              loading={engines === null}
              format={format}
              onFormat={setFormat}
              onQueued={queued}
              onOpenModels={onOpenModels}
              source={source?.kind === "sfx" ? source : null}
              onClearSource={() => setSource(null)}
            />
          )}

          {mode === "speech" && (
            <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                {/* The voice this take will speak in. */}
                <div
                  ref={voiceRef}
                  className="relative space-y-1.5"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setVoiceMenu(false);
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-ink-200">{t("generate.voice")}</span>
                    <button
                      type="button"
                      onClick={onOpenProfiles}
                      className="text-[11px] text-muted-foreground transition-colors hover:text-primary"
                    >
                      {t("generate.allProfiles", { count: profiles.length })}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setVoiceMenu(!voiceMenu)}
                    aria-expanded={voiceMenu}
                    className="flex w-full items-center gap-2.5 rounded-md border border-input bg-(--vc-well) px-2.5 py-2 text-left transition-colors hover:border-ink-500"
                  >
                    <VoiceAvatar seed={profile?.id ?? "none"} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-semibold text-foreground">
                          {profile?.name ?? t("generate.selectVoice")}
                        </span>
                        {voiceBadge && (
                          <Badge
                            tone={voiceBadge.tone}
                            dot
                            pulse={profile?.voice_status === "preparing"}
                          >
                            {t(voiceBadge.label)}
                          </Badge>
                        )}
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        {profile
                          ? `${profile.engine} · ${profile.preset_voice ?? profile.language}`
                          : t("generate.noVoices")}
                      </div>
                    </div>
                    <ChevronDown
                      className={cn(
                        "size-3.5 shrink-0 text-muted-foreground transition-transform",
                        voiceMenu && "rotate-180",
                      )}
                    />
                  </button>

                  {voiceMenu && (
                    <div className="vc-popover absolute inset-x-0 top-[calc(100%+4px)] z-30 max-h-64 overflow-y-auto rounded-md">
                      {profiles.length === 0 && (
                        <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                          {t("generate.noVoices")}
                        </div>
                      )}
                      {profiles.map((item) => {
                        const badge = VOICE_BADGE[item.voice_status];
                        const active = item.id === profile?.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setProfileId(item.id);
                              setVoiceMenu(false);
                            }}
                            className={cn(
                              "flex w-full items-center gap-2.5 border-b border-border/50 px-2.5 py-2 text-left transition-colors last:border-b-0",
                              active ? "bg-(--vc-primary-soft)" : "hover:bg-accent",
                            )}
                          >
                            <VoiceAvatar seed={item.id} size={26} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[12.5px] font-medium text-foreground">
                                {item.name}
                              </div>
                              <div className="truncate text-[10.5px] text-muted-foreground">
                                {item.engine} · {item.preset_voice ?? item.language}
                              </div>
                            </div>
                            {badge && <Badge tone={badge.tone}>{t(badge.label)}</Badge>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {voiceModels.length > 0 && (
                  <ModelPicker
                    options={voiceModels.map(
                      (item): ModelOption => ({
                        id: item.id,
                        title: item.title,
                        group: item.engine,
                        state: speechState(item),
                        note: item.downloaded
                          ? formatBytes(item.size_bytes)
                          : formatBytes(item.download_estimate_bytes),
                      }),
                    )}
                    value={voiceModel?.id ?? ""}
                    onChange={(id) => profile && setPickedModels((c) => ({ ...c, [profile.engine]: id }))}
                    onOpenModels={onOpenModels}
                    detail={voiceModel && <SpeechDetail model={voiceModel} />}
                  />
                )}

                {voiceModel && modelState !== "ready" && (
                  <Notice tone="warn">
                    {t("generate.modelNotice", {
                      model: voiceModel.title,
                      problem: t(MODEL_STATE_NOTICE[modelState]),
                    })}
                  </Notice>
                )}

                {engineStatus && !engineStatus.available && (
                  <Notice tone="bad">
                    {t("generate.engineMissing", { engine: engineStatus.name })}
                  </Notice>
                )}
                {profile?.engine === "qwen" && engineStatus?.device === "cpu" && (
                  <Notice tone="warn">{t("generate.qwenCpu")}</Notice>
                )}
                {kitten && engineStatus?.device === "cpu" && (
                  <Notice tone="warn">{t("generate.kittenCpu")}</Notice>
                )}

                {/* The focal point: the script desk. */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="vc-script"
                      className="text-[11.5px] font-medium text-ink-200"
                    >
                      {t("generate.script")}
                    </label>
                    <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                      {t("generate.words", { count: words })}
                    </span>
                  </div>

                  <div className="group overflow-hidden rounded-lg border border-input bg-(--vc-well) transition-colors vc-well focus-within:border-ring">
                    <Textarea
                      id="vc-script"
                      rows={8}
                      required
                      value={text}
                      placeholder={t("generate.script.placeholder")}
                      onChange={(e) => setText(e.target.value)}
                      className="min-h-[190px] w-full resize-y rounded-none border-0 bg-transparent px-3.5 py-3 text-[14px] leading-[1.68] shadow-none focus-visible:ring-0"
                    />
                    <div className="flex items-center justify-between gap-2 border-t border-border/70 bg-card/50 px-3 py-1.5">
                      {kitten ? (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="mr-0.5 text-[10px] text-muted-foreground">
                            {t("generate.insertTag")}
                          </span>
                          {KITTEN_TAGS.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() =>
                                setText((value) => `${value}${value && !value.endsWith(" ") ? " " : ""}${tag} `)
                              }
                              className="rounded-xs border border-border bg-secondary/70 px-1.5 py-[1px] font-mono text-[10px] text-ink-200 transition-colors hover:border-(--vc-primary-border) hover:text-primary"
                            >
                              {tag}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span className="text-[10.5px] text-muted-foreground">{t("generate.tip")}</span>
                      )}
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                        {t("generate.chars", { count: text.length })}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Delivery: KittenTTS 2 takes a style and a seed; the others a speed. */}
                {kitten ? (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={t("generate.style")}>
                      <Segmented<KittenStyle>
                        size="sm"
                        className="w-full justify-center"
                        value={style}
                        onChange={setStyle}
                        options={[
                          { value: "stable", label: t("generate.style.stable") },
                          { value: "expressive", label: t("generate.style.expressive") },
                        ]}
                      />
                    </Field>
                    <Field label={t("generate.seed")}>
                      <Input
                        value={seed}
                        inputMode="numeric"
                        placeholder={t("generate.seed.placeholder")}
                        onChange={(e) => setSeed(e.target.value.replace(/\D/g, "").slice(0, 9))}
                        className="vc-mono h-7 text-xs"
                      />
                    </Field>
                  </div>
                ) : (
                  <Field
                    label={t("generate.speed", {
                      speed: formatNumber(speed, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
                    })}
                    right={
                      speed !== 1 && (
                        <button
                          type="button"
                          onClick={() => setSpeed(1)}
                          title={t("generate.speedReset")}
                          aria-label={t("generate.speedReset")}
                          className="text-muted-foreground transition-colors hover:text-foreground"
                        >
                          <RotateCcw className="size-3" />
                        </button>
                      )
                    }
                  >
                    <Slider
                      min={0.5}
                      max={2}
                      step={0.05}
                      value={[speed]}
                      onValueChange={([next]) => setSpeed(next)}
                      aria-label={t("generate.speed", { speed: formatNumber(speed) })}
                    />
                    <div className="vc-mono relative h-3 text-[9.5px] text-muted-foreground/70" aria-hidden>
                      <span className="absolute left-0">0.5×</span>
                      <span className="absolute left-1/3 -translate-x-1/2">1.0×</span>
                      <span className="absolute left-2/3 -translate-x-1/2">1.5×</span>
                      <span className="absolute right-0">2.0×</span>
                    </div>
                  </Field>
                )}

                {enhancer && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="vc-enhance" className="text-[11.5px] font-medium text-ink-200">
                        {t("generate.enhance")}
                      </label>
                      <Switch
                        id="vc-enhance"
                        checked={enhance}
                        disabled={!enhancerReady}
                        onCheckedChange={(on) => setEnhanceChoice(on ? "on" : "off")}
                      />
                    </div>
                    <p className="text-[11px] leading-snug text-muted-foreground">
                      {enhancerReady ? t("generate.enhance.hint") : t("generate.enhance.missing")}{" "}
                      {!enhancerReady && (
                        <button
                          type="button"
                          onClick={onOpenModels}
                          className="text-primary hover:underline"
                        >
                          {t("generate.enhance.get")}
                        </button>
                      )}
                    </p>
                  </div>
                )}
              </div>

              {/* Pinned action dock: format + the one button that matters. */}
              <div className="flex shrink-0 items-center gap-2.5 border-t border-border bg-card/85 px-5 py-3">
                <OptionSelect
                  value={format}
                  onChange={(value) => setFormat(value as AudioFormat)}
                  className="w-24 shrink-0"
                  options={AUDIO_FORMATS.map((value) => ({ value, label: value.toUpperCase() }))}
                />
                <Button
                  type="submit"
                  size="lg"
                  className="flex-1"
                  disabled={!canGenerate}
                >
                  {busy ? <SpinnerIcon /> : <Wand2 className="size-4" />}
                  {busy ? t("generate.queueing") : t("generate.generate")}
                </Button>
              </div>
            </form>
          )}
        </div>

        {/* This session: the queue and the latest takes. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background vc-studio-grid">
          <SessionPanel
            mode={mode}
            generations={generations}
            names={names}
            modelTitles={modelTitles}
            exportFormat={preferences.default_output_format}
            onChanged={refresh}
            onEdit={startEdit}
            transcribing={!!health?.transcribing}
            onOpenTranscribe={onOpenTranscribe}
          />
        </div>
      </div>
    </div>
  );
}

const KITTEN_TAGS = ["[joyful]", "<laugh>", "(((emphasis)))"];

const VOICE_BADGE: Record<
  Profile["voice_status"],
  { tone: "good" | "warn" | "bad"; label: MessageKey }
> = {
  not_needed: { tone: "good", label: "generate.badge.preset" },
  ready: { tone: "good", label: "generate.badge.cloned" },
  preparing: { tone: "warn", label: "generate.badge.cloning" },
  pending: { tone: "warn", label: "generate.badge.pending" },
  failed: { tone: "bad", label: "generate.badge.failed" },
};

const WAVE_COLOR: Record<Generation["kind"], string> = {
  speech: "var(--vc-track-voice)",
  music: "var(--vc-track-music)",
  sfx: "var(--vc-track-sfx)",
};

/** The `Generation.kind` each Generate mode produces. */
const MODE_KIND: Record<Mode, Generation["kind"]> = {
  speech: "speech",
  music: "music",
  sfx: "sfx",
};

const EDIT_LABEL: Record<string, MessageKey> = {
  variation: "session.edit.variation",
  extend: "session.edit.extend",
  replace: "session.edit.replace",
};

/** "Variation" / "Extended" / "Part replaced" for a clip made from another clip. */
function editLabel(clip: Generation): string | undefined {
  const mode = clip.params?.edit;
  return typeof mode === "string" && EDIT_LABEL[mode] ? translate(EDIT_LABEL[mode]) : undefined;
}

function SessionPanel({
  mode,
  generations: all,
  names,
  modelTitles,
  exportFormat,
  onChanged,
  onEdit,
  transcribing,
  onOpenTranscribe,
}: {
  /** Only the clips of this mode are listed. */
  mode: Mode;
  generations: Generation[];
  names: Map<string, string>;
  /** Catalog id → title, for the model each clip was made with. */
  modelTitles: Map<string, string>;
  exportFormat: AudioFormat;
  onChanged: () => void | Promise<void>;
  /** Start a new clip from this one (music and effects only). */
  onEdit: (clip: Generation) => void;
  /** A transcription is running, so queued jobs wait for it. */
  transcribing: boolean;
  onOpenTranscribe: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const generations = all.filter((g) => g.kind === MODE_KIND[mode]);
  // Running jobs always show; the rest is the newest of what is left.
  const running = generations.filter((g) => ACTIVE.includes(g.status));
  const rest = generations
    .filter((g) => !ACTIVE.includes(g.status))
    .slice(0, Math.max(0, 20 - running.length));
  const total = generations.length;

  async function reveal(path: string | null) {
    if (!path) return;
    try {
      await api.reveal(path);
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function exportAs(id: string) {
    try {
      const asset = await api.convert({ generation_id: id, output_format: exportFormat });
      toast(t("session.exported", { name: asset.name }), "success");
      await onChanged();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function remove(id: string) {
    try {
      await api.deleteGeneration(id);
      await onChanged();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  return (
    <>
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border/80 bg-background/85 px-5">
        <div className="flex items-center gap-2">
          <h2 className="vc-micro text-ink-200">{t("session.title")}</h2>
          <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
            {running.length + rest.length}
            {total > 20 ? ` / ${total}` : ""}
          </span>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          {running.length > 0 ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-primary">
              <span className="size-1.5 rounded-full bg-primary vc-pulse-led" />
              {t("session.inQueue", { count: running.length })}
            </span>
          ) : (
            <span className="font-mono text-[10px]">{t("session.newest")}</span>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {running.length === 0 && rest.length === 0 ? (
          <Empty
            className="h-full"
            icon={
              mode === "speech" ? (
                <AudioLines className="size-5" />
              ) : mode === "music" ? (
                <Music2 className="size-5" />
              ) : (
                <Sparkles className="size-5" />
              )
            }
            title={
              mode === "speech"
                ? t("session.empty.speech")
                : mode === "music"
                  ? t("session.empty.music")
                  : t("session.empty.sfx")
            }
          />
        ) : (
          <>
            {running.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 font-mono text-[10.5px] tracking-wider text-muted-foreground uppercase">
                  <Layers className="size-3 text-primary" />
                  {t("session.activeQueue")}
                </div>
                {transcribing && running.some((g) => g.status === "queued") && (
                  <Notice
                    tone="info"
                    action={
                      <Button type="button" size="xs" variant="secondary" onClick={onOpenTranscribe}>
                        {t("transcribe.blocking.show")}
                      </Button>
                    }
                  >
                    {t("transcribe.blocking")}
                  </Notice>
                )}
                {running.map((g) => (
                  <TrackRow
                    key={g.id}
                    status={g.status === "processing" ? "processing" : "queued"}
                    leading={<KindIcon kind={g.kind} className="size-3" />}
                    title={truncate(g.text, 90)}
                    meta={g.status === "processing" ? t("session.generatingLocally") : t("session.oneAtATime")}
                    badge={
                      <Badge tone={g.status === "processing" ? "busy" : "neutral"}>
                        {g.status === "processing" ? t("session.badge.processing") : t("session.badge.queued")}
                      </Badge>
                    }
                  />
                ))}
              </div>
            )}

            {rest.length > 0 && (
              <div className="space-y-2">
                {running.length > 0 && (
                  <div className="pt-1 font-mono text-[10.5px] tracking-wider text-muted-foreground uppercase">
                    {t("session.recentTakes")}
                  </div>
                )}
                {rest.map((g) => {
                  const done = g.status === "completed" && !!g.audio_path;
                  // The voice's name belongs to speech; music and effects have none.
                  const who = g.kind === "speech" && g.profile_id ? names.get(g.profile_id) : undefined;
                  const made = typeof g.params?.model === "string" ? g.params.model : undefined;
                  const model = made ? (modelTitles.get(made) ?? made) : undefined;
                  return (
                    <TrackRow
                      key={g.id}
                      leading={<KindIcon kind={g.kind} className="size-3" />}
                      status={g.status === "failed" ? "failed" : undefined}
                      waveColor={WAVE_COLOR[g.kind]}
                      track={
                        done
                          ? {
                              id: g.id,
                              source: { generation_id: g.id },
                              path: g.audio_path!,
                              title: truncate(g.text, 90),
                              subtitle: [who, model, formatWhen(g.created_at)].filter(Boolean).join(" · "),
                            }
                          : undefined
                      }
                      title={truncate(g.text, 90)}
                      meta={
                        g.status === "failed" ? (
                          <span className="text-coral-red">{g.error ?? t("session.failedDefault")}</span>
                        ) : (
                          [
                            who,
                            model,
                            editLabel(g),
                            formatWhen(g.created_at),
                            g.duration_seconds != null && formatDuration(g.duration_seconds),
                            g.format?.toUpperCase(),
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        )
                      }
                      badge={
                        g.status === "failed" ? <Badge tone="bad">{t("session.badge.failed")}</Badge> : undefined
                      }
                      actions={
                        <>
                          {done && (
                            <>
                              {g.kind !== "speech" && (
                                <IconButton
                                  label={t("session.startFromThis")}
                                  size="icon-xs"
                                  onClick={() => onEdit(g)}
                                >
                                  <WandIcon className="size-3.5" />
                                </IconButton>
                              )}
                              <IconButton
                                label={t("session.showFile")}
                                size="icon-xs"
                                onClick={() => reveal(g.audio_path)}
                              >
                                <FolderIcon className="size-3.5" />
                              </IconButton>
                              <IconButton
                                label={t("session.exportAs", { format: exportFormat.toUpperCase() })}
                                size="icon-xs"
                                onClick={() => exportAs(g.id)}
                              >
                                <DownloadIcon className="size-3.5" />
                              </IconButton>
                            </>
                          )}
                          <IconButton
                            label={t("common.delete")}
                            size="icon-xs"
                            className="hover:text-coral-red"
                            onClick={() => remove(g.id)}
                          >
                            <TrashIcon className="size-3.5" />
                          </IconButton>
                        </>
                      }
                    />
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** What a speech model needs before it can run, judged from the Models list. */
function speechState(model: Model): ModelState {
  if (model.unavailable_reason) return "unsupported";
  if (!model.engine_available) return "install";
  return model.downloaded ? "ready" : "download";
}

const MODEL_STATE_NOTICE: Record<Exclude<ModelState, "ready">, MessageKey> = {
  install: "generate.modelState.install",
  download: "generate.modelState.download",
  unsupported: "generate.modelState.unsupported",
};

/** The chips and summary inside the model card: what the chosen model is. */
function SpeechDetail({ model }: { model: Model }) {
  const t = useT();
  return (
    <>
      {model.summary && (
        <span className="order-first basis-full pb-1 text-[11.5px] leading-snug text-muted-foreground">
          {model.summary}
        </span>
      )}
      <LicenseChip tier={model.license_tier} name={model.license_name} />
      <Badge>{model.clones_voices ? t("speechDetail.clones") : t("speechDetail.presets")}</Badge>
      {model.languages.length > 0 && (
        <Badge>{t("speechDetail.languages", { count: model.languages.length })}</Badge>
      )}
      {model.needs_gpu && <Badge>{t("speechDetail.gpu")}</Badge>}
    </>
  );
}
