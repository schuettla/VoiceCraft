import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../lib/api";
import type { Engine, Generation, Health, Profile } from "../lib/types";
import { formatBytes, formatWhen } from "../lib/format";
import { SPEECH_LANGUAGES, usePreferences } from "../lib/preferences";
import { languageName, useT, type MessageKey } from "@/i18n";
import { cn } from "@/lib/utils";
import { useAudio } from "../components/AudioPlayer";
import { VoiceAvatar } from "../components/VoiceAvatar";

import { useToast } from "../components/Toaster";
import { useConfirm } from "../components/Confirm";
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { Captions, Check, Loader2, Pause, Play, Plus, RefreshCw, Search, Upload, Users, Volume2 } from "lucide-react";
import { SpinnerIcon, TrashIcon } from "../components/icons";

const DEFAULT_KITTEN_VOICE = "Bruno";

/** The three speech engines, as cards: what each one is good at, in one line. */
const ENGINE_CARDS: { id: Engine; name: string; hint: MessageKey }[] = [
  { id: "qwen", name: "Qwen3-TTS", hint: "profiles.card.qwen" },
  { id: "kitten", name: "KittenTTS 2", hint: "profiles.card.kitten" },
  { id: "kokoro", name: "Kokoro", hint: "profiles.card.kokoro" },
];

/** "AirportAnnouncer" → "Airport Announcer", for KittenTTS 2's CamelCase voice names. */
function spaced(voice: string): string {
  return voice.replace(/([a-z])([A-Z])/g, "$1 $2");
}

/** A profile is still being cloned — the list re-polls while any is in flight. */
function inFlight(profile: Profile): boolean {
  return profile.voice_status === "pending" || profile.voice_status === "preparing";
}

/** A voice a transcript offers to make: its clip and what is said in it. */
export type VoiceDraft = { sample: File; text: string; language: string | null };

const SNIPPET_POLL_MS = 1000;

export function ProfilesPage({
  health,
  draft,
  onDraftUsed,
}: {
  health: Health | null;
  /** Set by Transcribe ("make a voice"); the form opens with it filled in. */
  draft?: VoiceDraft | null;
  /** Called once the draft has been applied, so it isn't applied twice. */
  onDraftUsed?: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [creating, setCreating] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [voices, setVoices] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // null means "whatever Settings says" until the user picks something else.
  const preferences = usePreferences();
  const [name, setName] = useState("");
  const [chosenEngine, setEngine] = useState<Engine | null>(null);
  const [chosenLanguage, setLanguage] = useState<string | null>(null);
  const engine = chosenEngine ?? preferences.default_engine;
  const language = chosenLanguage ?? preferences.default_language;
  const [chosenVoice, setPresetVoice] = useState<string | null>(null);
  const [presetSearch, setPresetSearch] = useState("");
  // A KittenTTS 2 profile is a clone *or* a preset, never both.
  const [kittenMode, setKittenMode] = useState<"clone" | "preset">("clone");
  const [sampleText, setSampleText] = useState("");
  const [sample, setSample] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Reading the sample's words runs on the backend and may wait behind other jobs.
  const [reading, setReading] = useState(false);
  const alive = useRef(true);
  const currentSample = useRef<File | null>(null);
  currentSample.current = sample;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const usesPreset = engine === "kokoro" || (engine === "kitten" && kittenMode === "preset");
  // Each engine has its own voice list, so a stale choice (Kokoro's af_heart
  // while Kitten is selected) falls back to that engine's first sensible one.
  const presetVoice =
    chosenVoice && voices.includes(chosenVoice)
      ? chosenVoice
      : voices.includes(DEFAULT_KITTEN_VOICE) && engine === "kitten"
        ? DEFAULT_KITTEN_VOICE
        : (voices[0] ?? "");

  const shownPresets = useMemo(() => {
    const query = presetSearch.trim().toLowerCase();
    if (!query) return voices;
    return voices.filter((voice) => voice.toLowerCase().includes(query));
  }, [voices, presetSearch]);

  useEffect(() => {
    if (!draft) return;
    // Only a clone has a sample: a preset-only engine would hide the form.
    setEngine((current) => ((current ?? preferences.default_engine) === "kokoro" ? "qwen" : current));
    setKittenMode("clone");
    if (draft.language && (SPEECH_LANGUAGES as readonly string[]).includes(draft.language)) {
      setLanguage(draft.language);
    }
    setSample(draft.sample);
    setSampleText(draft.text);
    setCreating(true);
    onDraftUsed?.();
  }, [draft, onDraftUsed, preferences.default_engine]);

  const refresh = useCallback(async () => {
    try {
      setProfiles(await api.listProfiles());
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (engine === "qwen") {
      setVoices([]);
      return;
    }
    let live = true;
    api
      .presetVoices(engine)
      .then((list) => live && setVoices(list))
      .catch(() => live && setVoices([]));
    return () => {
      live = false;
    };
  }, [engine]);

  // Cloning happens on the backend's worker thread; poll while it runs so the
  // row turns green on its own rather than needing a page switch.
  const cloning = profiles.some(inFlight);
  useEffect(() => {
    if (!cloning) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [cloning, refresh]);

  const engineStatus = health?.engines.find((e) => e.name === engine);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const form = new FormData();
      form.set("name", name);
      form.set("engine", engine);
      form.set("language", language);
      if (usesPreset) {
        if (!presetVoice) throw new ApiError(t("profiles.err.preset"), 400);
        form.set("preset_voice", presetVoice);
      } else {
        if (!sample) throw new ApiError(t("profiles.err.sample"), 400);
        // KittenTTS 2 would otherwise download Whisper (~3 GB) to transcribe it.
        if (engine === "kitten" && !sampleText.trim()) {
          throw new ApiError(t("profiles.err.transcript"), 400);
        }
        form.set("sample", sample);
        if (sampleText.trim()) form.set("sample_text", sampleText.trim());
      }
      await api.createProfile(form);
      toast(
        usesPreset ? t("profiles.created", { name }) : t("profiles.cloning", { name }),
        "success",
      );
      setName("");
      setSample(null);
      setSampleText("");
      setPresetSearch("");
      if (fileInput.current) fileInput.current.value = "";
      setCreating(false);
      await refresh();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  /** Write what is said in the sample into the transcript field. */
  async function readSample() {
    if (!sample) return;
    setReading(true);
    try {
      let job = await api.startSnippet(sample);
      while (alive.current && (job.status === "queued" || job.status === "processing")) {
        await new Promise((resolve) => window.setTimeout(resolve, SNIPPET_POLL_MS));
        job = await api.snippet(job.id);
      }
      if (!alive.current) return;
      if (job.status === "failed") throw new ApiError(job.error ?? "", 500);
      if (currentSample.current !== sample) return; // another clip was chosen meanwhile
      if (job.text) setSampleText(job.text);
      else toast(t("profiles.transcript.fill.none"), "info");
    } catch (error) {
      if (alive.current) toast((error as Error).message, "error");
    } finally {
      if (alive.current) setReading(false);
    }
  }

  async function remove(profile: Profile) {
    const ok = await confirm({
      title: t("profiles.delete.title", { name: profile.name }),
      description: t("profiles.delete.body"),
      confirmLabel: t("profiles.delete.confirm"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.deleteProfile(profile.id);
      await refresh();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function recloneVoice(profile: Profile) {
    try {
      await api.prepareVoice(profile.id);
      await refresh();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  return (
    <>
      <PageHeader
        title={t("profiles.title")}
        description={t("profiles.count", { count: profiles.length })}
        actions={
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-3.5" /> {t("profiles.new")}
          </Button>
        }
      />

      {profiles.length === 0 ? (
        <Empty
          icon={<Users className="size-5" />}
          title={t("profiles.empty.title")}
          action={
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="size-3.5" /> {t("profiles.new")}
            </Button>
          }
        >
          {t("profiles.empty.body")}
        </Empty>
      ) : (
        <div className="mx-auto max-w-4xl space-y-2.5">
          {profiles.map((profile) => (
            <ProfileCard
              key={profile.id}
              profile={profile}
              onDelete={() => remove(profile)}
              onReclone={() => recloneVoice(profile)}
            />
          ))}
        </div>
      )}

      <Sheet open={creating} onOpenChange={setCreating}>
        <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{t("profiles.sheet.title")}</SheetTitle>
            <SheetDescription>{t("profiles.sheet.description")}</SheetDescription>
          </SheetHeader>

          <form id="profile-form" onSubmit={submit} className="flex-1 space-y-4 px-4">
            <Field label={t("profiles.name")}>
              <Input
                value={name}
                required
                maxLength={200}
                placeholder={t("profiles.name.placeholder")}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>

            <Field label={t("profiles.engine")}>
              <div className="space-y-1.5">
                {ENGINE_CARDS.map((card) => {
                  const active = engine === card.id;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => setEngine(card.id)}
                      className={cn(
                        "flex w-full items-start justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors",
                        active
                          ? "border-(--vc-primary-border) bg-(--vc-primary-soft)"
                          : "border-border bg-(--vc-well) hover:border-ink-500",
                      )}
                    >
                      <div>
                        <div className="text-[12.5px] font-semibold text-foreground">{card.name}</div>
                        <div className="text-[11px] leading-snug text-muted-foreground">{t(card.hint)}</div>
                      </div>
                      {active && <Check className="mt-0.5 size-4 shrink-0 text-primary" />}
                    </button>
                  );
                })}
              </div>
            </Field>

            {engine === "kitten" && (
              <Field label={t("profiles.voiceSource")}>
                <Segmented<"clone" | "preset">
                  size="sm"
                  className="w-full justify-center"
                  value={kittenMode}
                  onChange={setKittenMode}
                  options={[
                    { value: "clone", label: t("profiles.source.clone") },
                    { value: "preset", label: t("profiles.source.preset") },
                  ]}
                />
              </Field>
            )}

            {engineStatus && !engineStatus.available && (
              <Notice tone="warn">
                {engineStatus.detail ?? t("profiles.engineMissing")} {t("profiles.engineMissing.tail")}
              </Notice>
            )}

            {/* KittenTTS 2 takes no language setting: it speaks the language of the text. */}
            {engine !== "kitten" && (
              <Field label={t("profiles.language")}>
                <OptionSelect
                  value={language}
                  onChange={setLanguage}
                  options={SPEECH_LANGUAGES.map((code) => ({ value: code, label: languageName(code) }))}
                />
              </Field>
            )}

            {usesPreset ? (
              <Field
                label={t("profiles.presetVoice")}
                meta={t("profiles.presetVoice.count", { count: shownPresets.length })}
                hint={engine === "kitten" ? t("profiles.presetVoice.hint") : undefined}
              >
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={presetSearch}
                    placeholder={t("profiles.presetVoice.search")}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    className="h-7 pl-8 text-xs"
                  />
                </div>
                <div className="max-h-44 divide-y divide-border/50 overflow-y-auto rounded-md border border-border bg-(--vc-well)">
                  {shownPresets.map((voice) => {
                    const active = voice === presetVoice;
                    return (
                      <button
                        key={voice}
                        type="button"
                        onClick={() => setPresetVoice(voice)}
                        className={cn(
                          "flex w-full items-center justify-between px-3 py-1.5 text-left font-mono text-xs transition-colors",
                          active ? "bg-(--vc-primary-soft) text-primary" : "text-ink-200 hover:bg-accent",
                        )}
                      >
                        <span className="truncate">{engine === "kitten" ? spaced(voice) : voice}</span>
                        {active && <Check className="size-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                  {shownPresets.length === 0 && (
                    <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                      {t("profiles.presetVoice.none")}
                    </div>
                  )}
                </div>
              </Field>
            ) : (
              <>
                <Field label={t("profiles.sample")} meta={t("profiles.sample.formats")}>
                  <input
                    ref={fileInput}
                    type="file"
                    accept="audio/*"
                    className="sr-only"
                    onChange={(e) => setSample(e.target.files?.[0] ?? null)}
                  />
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    className={cn(
                      "flex w-full flex-col items-center justify-center gap-1.5 rounded-md border border-dashed px-4 py-5 text-center transition-colors",
                      sample
                        ? "border-(--vc-primary-border) bg-(--vc-primary-soft)/50"
                        : "border-input bg-(--vc-well) hover:border-ink-400",
                    )}
                  >
                    <Upload className={cn("size-4", sample ? "text-primary" : "text-muted-foreground")} />
                    {sample ? (
                      <>
                        <span className="font-mono text-xs font-medium text-foreground">{sample.name}</span>
                        <span className="text-[10.5px] text-muted-foreground">
                          {formatBytes(sample.size)} · {t("profiles.sample.replace")}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="text-xs font-medium text-foreground">
                          {t("profiles.sample.choose")}
                        </span>
                        <span className="text-[10.5px] text-muted-foreground">
                          {t("profiles.sample.clean")}
                        </span>
                      </>
                    )}
                  </button>
                </Field>

                <Field
                  label={
                    engine === "kitten" ? t("profiles.transcript") : t("profiles.transcript.optional")
                  }
                  right={
                    sample && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={reading}
                        onClick={() => void readSample()}
                      >
                        {reading ? <Loader2 className="size-3 animate-spin" /> : <Captions className="size-3" />}
                        {reading ? t("profiles.transcript.fill.busy") : t("profiles.transcript.fill")}
                      </Button>
                    )
                  }
                  hint={
                    engine === "kitten"
                      ? t("profiles.transcript.hint.kitten")
                      : t("profiles.transcript.hint")
                  }
                >
                  <Textarea
                    rows={3}
                    value={sampleText}
                    required={engine === "kitten"}
                    placeholder={
                      engine === "kitten"
                        ? t("profiles.transcript.placeholder.kitten")
                        : t("profiles.transcript.placeholder")
                    }
                    onChange={(e) => setSampleText(e.target.value)}
                    className="resize-y text-[13px] leading-relaxed"
                  />
                </Field>

                <Notice tone="privacy">{t("profiles.cloneNotice")}</Notice>
              </>
            )}
          </form>

          <SheetFooter>
            <Button type="submit" form="profile-form" disabled={busy || !name.trim()}>
              {busy && <SpinnerIcon />}
              {busy ? t("profiles.creating") : usesPreset ? t("profiles.createPreset") : t("profiles.createClone")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}

function ProfileCard({
  profile,
  onDelete,
  onReclone,
}: {
  profile: Profile;
  onDelete: () => void;
  onReclone: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const audio = useAudio();
  const [testing, setTesting] = useState(false);

  const ready = profile.voice_status === "ready" || profile.voice_status === "not_needed";

  /** Speak a fixed line, then play it in the shared player — proof the clone works. */
  async function test() {
    setTesting(true);
    try {
      let generation: Generation = await api.previewVoice(profile.id);
      while (generation.status === "queued" || generation.status === "processing") {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        generation = await api.getGeneration(generation.id);
      }
      if (generation.status === "completed" && generation.audio_path) {
        audio.play({
          id: `preview:${generation.id}`,
          path: generation.audio_path,
          title: t("profiles.testTitle", { name: profile.name }),
          subtitle: t("profiles.testSubtitle"),
        });
      } else {
        toast(generation.error ?? t("profiles.testFailed"), "error");
      }
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setTesting(false);
    }
  }

  const meta = [
    profile.engine,
    profile.engine === "kitten" ? null : profile.language,
    profile.preset_voice,
    formatWhen(profile.created_at),
  ]
    .filter(Boolean)
    .join(" · ");

  const sampleId = `sample:${profile.id}`;
  const playingSample = audio.track?.id === sampleId && audio.playing;

  return (
    <div
      className={cn(
        "flex items-start gap-3.5 rounded-lg border bg-card px-4 py-3.5 transition-colors vc-raised",
        profile.voice_status === "failed" ? "border-destructive/35" : "border-border hover:border-ink-500",
      )}
    >
      <div className="relative shrink-0">
        <VoiceAvatar seed={profile.id} size={44} />
        {profile.sample_path && (
          <button
            type="button"
            onClick={() =>
              audio.play({
                id: sampleId,
                path: profile.sample_path!,
                title: profile.name,
                subtitle: t("profiles.sampleSubtitle"),
              })
            }
            title={playingSample ? t("player.pause") : t("player.play")}
            aria-label={playingSample ? t("player.pause") : t("player.play")}
            className={cn(
              "absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full border border-border bg-popover text-foreground shadow-sm transition-colors hover:border-primary hover:text-primary",
              playingSample && "border-primary bg-primary text-primary-foreground",
            )}
          >
            {playingSample ? (
              <Pause className="size-2.5 fill-current" />
            ) : (
              <Play className="ml-[1px] size-2.5 fill-current" />
            )}
          </button>
        )}
      </div>

      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="vc-heading truncate text-[14px] font-semibold text-foreground">{profile.name}</h3>
          <VoiceBadge profile={profile} />
        </div>
        <div className="truncate font-mono text-[11px] text-muted-foreground">{meta}</div>
        <div className="pt-0.5">
          <VoiceDetail profile={profile} onReclone={onReclone} />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 self-center">
        <Button size="sm" variant="secondary" disabled={!ready || testing} onClick={test}>
          {testing ? (
            <>
              <Loader2 className="size-3.5 animate-spin" /> {t("profiles.testing")}
            </>
          ) : (
            <>
              <Volume2 className="size-3.5" /> {t("profiles.testVoice")}
            </>
          )}
        </Button>
        <IconButton label={t("profiles.delete.confirm")} className="hover:text-coral-red" onClick={onDelete}>
          <TrashIcon />
        </IconButton>
      </div>
    </div>
  );
}

function VoiceBadge({ profile }: { profile: Profile }) {
  const t = useT();
  switch (profile.voice_status) {
    case "ready":
      return (
        <Badge tone="good" dot>
          {t("profiles.badge.ready")}
        </Badge>
      );
    case "preparing":
      return (
        <Badge tone="warn" dot pulse>
          {t("profiles.badge.cloning")}
        </Badge>
      );
    case "pending":
      return (
        <Badge tone="warn" dot>
          {t("profiles.badge.queued")}
        </Badge>
      );
    case "failed":
      return (
        <Badge tone="bad" dot>
          {t("profiles.badge.failed")}
        </Badge>
      );
    default:
      return (
        <Badge tone="neutral" dot>
          {t("profiles.badge.preset")}
        </Badge>
      );
  }
}

/** The line that explains what the profile actually holds. */
function VoiceDetail({ profile, onReclone }: { profile: Profile; onReclone: () => void }) {
  const t = useT();
  if (profile.voice_status === "not_needed") {
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        {profile.engine === "kitten"
          ? t("profiles.detail.presetKitten")
          : t("profiles.detail.presetKokoro")}
      </p>
    );
  }

  if (profile.voice_status === "failed") {
    return (
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="text-xs text-coral-red">
          {profile.voice_error ?? t("profiles.detail.extractFailed")}
        </span>
        <button
          type="button"
          onClick={onReclone}
          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-foreground underline underline-offset-2 hover:text-primary"
        >
          <RefreshCw className="size-3" /> {t("profiles.detail.retry")}
        </button>
      </div>
    );
  }

  if (profile.voice_status !== "ready") {
    return (
      <div className="max-w-md space-y-1.5">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {profile.voice_status === "preparing"
            ? t("profiles.detail.preparing")
            : t("profiles.detail.waiting")}{" "}
          {t("profiles.detail.firstRun")}
        </p>
        {profile.voice_status === "preparing" && (
          <div className="vc-indeterminate-bar h-1 rounded-full" />
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
      <span className="text-ink-200">
        {t("profiles.detail.saved")}
        {profile.voice_prepared_at ? ` ${formatWhen(profile.voice_prepared_at)}` : ""}
        {" · "}
        {profile.voice_mode === "icl"
          ? t("profiles.detail.icl")
          : t("profiles.detail.embeddingOnly")}
      </span>
      {profile.voice_mode !== "icl" && (
        <span className="text-[11px] text-warning">{t("profiles.detail.addTranscript")}</span>
      )}
      <button
        type="button"
        onClick={onReclone}
        className="inline-flex items-center gap-1 text-[11.5px] text-primary hover:underline"
      >
        <RefreshCw className="size-3" />
        {t("profiles.detail.reclone")}
      </button>
    </div>
  );
}
