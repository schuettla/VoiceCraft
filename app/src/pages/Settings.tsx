import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import type { AudioFormat, Engine, KittenStyle, Preferences, Settings } from "../lib/types";
import { formatBytes, formatDuration } from "../lib/format";
import { SPEECH_LANGUAGES, setCachedPreferences } from "../lib/preferences";
import { useToast } from "../components/Toaster";
import { useConfirm } from "../components/Confirm";
import { dictationApi, isTauri, openExternal, type DictationStatus } from "../lib/tauri";
import {
  autoCheckEnabled,
  checkForUpdate,
  markChecked,
  setAutoCheckEnabled,
  type UpdateInfo,
} from "../lib/updates";
import { ATTRIBUTIONS } from "../lib/attributions";
import { useRemembered } from "../lib/remember";
import { THEMES, THEME_META, useTheme } from "../lib/theme";
import { AudioLines, Check, Cpu, HardDrive, Info, Keyboard, Languages, RefreshCw, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { ExternalLink } from "../components/ExternalLink";
import { BrandMark } from "../components/AppSidebar";
import {
  Badge,
  Empty,
  Notice,
  OptionSelect,
  PageHeader,
  SettingRow,
  cx,
} from "../components/common";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  LANGUAGES,
  getSystemLanguage,
  hasMessage,
  languageName,
  t as translate,
  useLanguage,
  useT,
  type LanguagePreference,
  type MessageKey,
} from "@/i18n";

/** Idle times offered for unloading models; a value saved some other way is added to the list. */
const IDLE_MINUTES = [0, 2, 5, 10, 30, 60, 120];

function idleLabel(minutes: number): string {
  if (minutes === 0) return translate("settings.idleNever");
  return minutes >= 60 && minutes % 60 === 0
    ? translate("fmt.hours", { count: minutes / 60 })
    : translate("fmt.minutes", { count: minutes });
}

/** A slider with its value beside it, for the length defaults. */
function ValueSlider({
  value, min, max, step, text, onChange,
}: {
  value: number; min: number; max: number; step: number; text: string;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex w-56 items-center gap-2.5">
      <Slider min={min} max={max} step={step} value={[value]} onValueChange={([next]) => onChange(next)} />
      <span className="w-12 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">{text}</span>
    </div>
  );
}

const FORMATS: AudioFormat[] = ["wav", "mp3", "ogg", "flac"];
const MP3_BITRATES = [96, 128, 160, 192, 256, 320];
/** Vorbis quality levels and the bitrate each is roughly worth. */
const OGG_QUALITIES: { value: number; kbps: number }[] = [
  { value: 3, kbps: 112 },
  { value: 4, kbps: 128 },
  { value: 5, kbps: 160 },
  { value: 6, kbps: 192 },
  { value: 7, kbps: 224 },
  { value: 8, kbps: 256 },
  { value: 9, kbps: 320 },
  { value: 10, kbps: 500 },
];

function oggLabel({ value, kbps }: { value: number; kbps: number }): string {
  const key: MessageKey =
    value === 5 ? "settings.ogg.qDefault" : value === 10 ? "settings.ogg.qBest" : "settings.ogg.q";
  return translate(key, { q: value, kbps });
}

function mp3Label(kbps: number): string {
  const key: MessageKey =
    kbps === 192 ? "settings.kbpsDefault" : kbps === 320 ? "settings.kbpsBest" : "settings.kbps";
  return translate(key, { kbps });
}

const CATEGORIES = [
  { id: "general", icon: Languages },
  { id: "hardware", icon: Cpu },
  { id: "defaults", icon: SlidersHorizontal },
  { id: "generation", icon: AudioLines },
  { id: "dictation", icon: Keyboard },
  { id: "storage", icon: HardDrive },
  { id: "updates", icon: RefreshCw },
  { id: "about", icon: Info },
] as const satisfies readonly { id: string; icon: LucideIcon }[];
type CategoryId = (typeof CATEGORIES)[number]["id"];

export function SettingsPage({ onRunSetup }: { onRunSetup: () => void }) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [autoUpdates, setAutoUpdates] = useState(autoCheckEnabled);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);

  async function checkUpdates() {
    setBusy("update");
    try {
      const info = await checkForUpdate();
      markChecked();
      setUpdate(info);
    } catch (caught) {
      toast((caught as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  const refresh = useCallback(async () => {
    try {
      const next = await api.settings();
      setSettings(next);
      setCachedPreferences(next.preferences);
      setError(null);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function run(id: string, action: () => Promise<unknown>, done?: string) {
    setBusy(id);
    try {
      await action();
      await refresh();
      if (done) toast(done, "success");
    } catch (caught) {
      toast((caught as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  async function savePreference(patch: Partial<Preferences>) {
    if (!settings) return;
    const next = { ...settings.preferences, ...patch };
    setSettings({ ...settings, preferences: next }); // no lag on a control
    setCachedPreferences(next);
    try {
      const saved = await api.savePreferences(next);
      setSettings(saved);
      setCachedPreferences(saved.preferences);
    } catch (caught) {
      toast((caught as Error).message, "error");
      await refresh();
    }
  }

  async function cleanup() {
    const ok = await confirm({
      title: t("settings.reclaim.confirmTitle"),
      description: t("settings.reclaim.confirmBody"),
      confirmLabel: t("common.delete"),
      destructive: true,
    });
    if (!ok) return;
    setBusy("cleanup");
    try {
      const result = await api.cleanup();
      await refresh();
      toast(
        result.files_removed
          ? t("settings.reclaim.removed", {
              count: result.files_removed,
              size: formatBytes(result.bytes_freed),
            })
          : t("settings.reclaim.nothing"),
        "success",
      );
    } catch (caught) {
      toast((caught as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  // Updates and hotkey dictation belong to the desktop app.
  const categories = CATEGORIES.filter((item) => (item.id !== "updates" && item.id !== "dictation") || isTauri());
  const [category, setCategory] = useRemembered<CategoryId>(
    "voicecraft.settings.category",
    "general",
    CATEGORIES.map((item) => item.id),
  );

  if (!settings) {
    return (
      <SettingsLayout categories={categories} category={category} onSelect={setCategory}>
        {category === "general" ? (
          <GeneralSection />
        ) : (
          <Empty>{error ?? t("common.loading")}</Empty>
        )}
      </SettingsLayout>
    );
  }

  const { gpu, ffmpeg, preferences } = settings;
  const totalBytes = settings.directories.reduce((sum, dir) => sum + dir.bytes, 0);

  return (
    <SettingsLayout categories={categories} category={category} onSelect={setCategory}>
        {category === "general" && <GeneralSection />}

        {category === "hardware" && (
          <>
            <PaneHeading title={t("settings.hardware.title")} description={t("settings.hardware.description")} />
            <Group>
              <SettingRow
                label="GPU"
                description={
                  gpu.cuda
                    ? gpu.device_name
                    : t("settings.noCuda")
                }
              >
                {gpu.cuda ? (
                  <span className="flex items-center gap-2">
                    {gpu.capability && (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {t("settings.compute", { capability: gpu.capability })}
                      </span>
                    )}
                    <Badge tone="good" dot>CUDA</Badge>
                  </span>
                ) : (
                  <Badge tone="warn">{t("settings.cpuOnly")}</Badge>
                )}
              </SettingRow>
              <SettingRow label="VRAM" description={t("settings.vramAllocated")}>
                <span className="font-mono text-xs tabular-nums text-foreground">
                  {gpu.vram_total_bytes && gpu.vram_free_bytes != null
                    ? `${formatBytes(gpu.vram_total_bytes - gpu.vram_free_bytes)} / ${formatBytes(gpu.vram_total_bytes)}`
                    : "—"}
                </span>
              </SettingRow>
              <SettingRow label="PyTorch">
                <span className="font-mono text-xs text-ink-200">
                  {gpu.torch ?? t("settings.pytorchMissing")}
                </span>
              </SettingRow>
              <SettingRow label={t("settings.precision")}>
                <span className="font-mono text-xs text-ink-200">{gpu.precision ?? "—"}</span>
              </SettingRow>
              <SettingRow label="ffmpeg">
                {ffmpeg.available ? (
                  <span className="flex min-w-0 items-center gap-2">
                    <Badge tone="good" dot>{t("settings.ffmpegFound")}</Badge>
                    <span className="max-w-56 truncate font-mono text-[11px] text-muted-foreground">
                      {ffmpeg.ffmpeg_path}
                    </span>
                  </span>
                ) : (
                  <Badge tone="bad">{t("settings.ffmpegMissing")}</Badge>
                )}
              </SettingRow>
              <SettingRow label={t("settings.backend")}>
                <span className="selectable-text font-mono text-xs text-ink-200">
                  {settings.host}:{settings.port}
                </span>
              </SettingRow>
              <SettingRow
                label={t("settings.freeVram")}
                description={
                  settings.engines_loaded.length
                    ? t("settings.loaded", { list: settings.engines_loaded.join(", ") })
                    : t("settings.noneLoaded")
                }
              >
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy === "unload" || settings.engines_loaded.length === 0}
                  onClick={() => run("unload", api.unloadModels, t("settings.unloaded"))}
                >
                  {t("settings.freeVram")}
                </Button>
              </SettingRow>
              {isTauri() && (
                <SettingRow label={t("settings.rerunSetup")} description={t("settings.rerunSetup.description")}>
                  <Button size="sm" variant="outline" onClick={onRunSetup}>
                    {t("settings.rerunSetup")}
                  </Button>
                </SettingRow>
              )}
            </Group>
            {gpu.detail && <Notice tone="warn">{gpu.detail}</Notice>}
          </>
        )}

        {category === "defaults" && (
          <>
            <PaneHeading title={t("settings.defaults.title")} description={t("settings.defaults.description")} />
            <Group>
              <SettingRow label={t("settings.engineForProfiles")}>
                <OptionSelect
                  className="w-56"
                  value={preferences.default_engine}
                  onChange={(value) => void savePreference({ default_engine: value as Engine })}
                  options={[
                    { value: "qwen", label: t("settings.engine.qwen") },
                    { value: "kitten", label: t("settings.engine.kitten") },
                    { value: "kokoro", label: t("settings.engine.kokoro") },
                  ]}
                />
              </SettingRow>
              <SettingRow
                label={t("settings.speechLanguage")}
                description={t("settings.speechLanguage.description")}
              >
                <OptionSelect
                  className="w-56"
                  value={preferences.default_language}
                  onChange={(value) => void savePreference({ default_language: value })}
                  options={SPEECH_LANGUAGES.map((code) => ({ value: code, label: languageName(code) }))}
                />
              </SettingRow>
              <SettingRow label={t("settings.exportFormat")}>
                <OptionSelect
                  className="w-28"
                  value={preferences.default_output_format}
                  onChange={(value) =>
                    void savePreference({ default_output_format: value as AudioFormat })
                  }
                  options={FORMATS.map((format) => ({ value: format, label: format.toUpperCase() }))}
                />
              </SettingRow>
              <SettingRow
                label={t("settings.mp3Quality")}
                description={t("settings.mp3Quality.description")}
              >
                <OptionSelect
                  className="w-36"
                  value={String(preferences.mp3_bitrate_kbps)}
                  onChange={(value) => void savePreference({ mp3_bitrate_kbps: Number(value) })}
                  options={[...new Set([...MP3_BITRATES, preferences.mp3_bitrate_kbps])]
                    .sort((a, b) => a - b)
                    .map((kbps) => ({ value: String(kbps), label: mp3Label(kbps) }))}
                />
              </SettingRow>
              <SettingRow
                label={t("settings.oggQuality")}
                description={t("settings.oggQuality.description")}
              >
                <OptionSelect
                  className="w-36"
                  value={String(preferences.ogg_quality)}
                  onChange={(value) => void savePreference({ ogg_quality: Number(value) })}
                  options={OGG_QUALITIES.map((quality) => ({
                    value: String(quality.value),
                    label: oggLabel(quality),
                  }))}
                />
              </SettingRow>
              <SettingRow
                label={t("settings.crossfade")}
                description={t("settings.crossfade.description")}
              >
                <div className="flex w-56 items-center gap-2.5">
                  <Slider
                    min={0}
                    max={500}
                    step={10}
                    value={[preferences.default_crossfade_ms]}
                    onValueChange={([next]) => void savePreference({ default_crossfade_ms: next })}
                  />
                  <span className="w-12 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
                    {preferences.default_crossfade_ms} ms
                  </span>
                </div>
              </SettingRow>
            </Group>
          </>
        )}

        {category === "generation" && (
          <>
            <PaneHeading title={t("settings.generation.title")} description={t("settings.generation.description")} />
            <Group>
              <SettingRow label={t("settings.musicLength")} description={t("settings.musicLength.description")}>
                <ValueSlider
                  min={10}
                  max={300}
                  step={5}
                  value={preferences.default_music_seconds}
                  text={formatDuration(preferences.default_music_seconds)}
                  onChange={(next) => void savePreference({ default_music_seconds: next })}
                />
              </SettingRow>
              <SettingRow label={t("settings.musicVocals")} description={t("settings.musicVocals.description")}>
                <OptionSelect
                  className="w-56"
                  value={preferences.default_music_vocals}
                  onChange={(value) =>
                    void savePreference({ default_music_vocals: value as Preferences["default_music_vocals"] })
                  }
                  options={[
                    { value: "instrumental", label: t("settings.instrumental") },
                    { value: "vocals", label: t("settings.withLyrics") },
                  ]}
                />
              </SettingRow>
              <SettingRow label={t("settings.sfxLength")}>
                <ValueSlider
                  min={1}
                  max={30}
                  step={0.5}
                  value={preferences.default_sfx_seconds}
                  text={`${preferences.default_sfx_seconds} s`}
                  onChange={(next) => void savePreference({ default_sfx_seconds: next })}
                />
              </SettingRow>
              <SettingRow label={t("settings.sfxTakes")} description={t("settings.sfxTakes.description")}>
                <OptionSelect
                  className="w-28"
                  value={String(preferences.default_sfx_takes)}
                  onChange={(value) => void savePreference({ default_sfx_takes: Number(value) })}
                  options={[1, 2, 3, 4].map((n) => ({ value: String(n), label: String(n) }))}
                />
              </SettingRow>
              <SettingRow
                label={t("settings.kittenStyle")}
                description={t("settings.kittenStyle.description")}
              >
                <OptionSelect
                  className="w-36"
                  value={preferences.default_kitten_style}
                  onChange={(value) => void savePreference({ default_kitten_style: value as KittenStyle })}
                  options={[
                    { value: "stable", label: t("settings.stable") },
                    { value: "expressive", label: t("settings.expressive") },
                  ]}
                />
              </SettingRow>
              <SettingRow
                label={t("settings.idleUnload")}
                description={t("settings.idleUnload.description")}
              >
                <OptionSelect
                  className="w-36"
                  value={String(preferences.idle_unload_minutes)}
                  onChange={(value) => void savePreference({ idle_unload_minutes: Number(value) })}
                  options={[...new Set([...IDLE_MINUTES, preferences.idle_unload_minutes])]
                    .sort((a, b) => a - b)
                    .map((minutes) => ({ value: String(minutes), label: idleLabel(minutes) }))}
                />
              </SettingRow>
            </Group>
          </>
        )}

        {category === "dictation" && (
          <DictationSection preferences={preferences} savePreference={savePreference} />
        )}

        {category === "storage" && (
          <>
            <PaneHeading
              title={t("settings.storage.title")}
              description={
                settings.free_bytes != null
                  ? t("settings.storage.sizeFree", {
                      size: formatBytes(totalBytes),
                      free: formatBytes(settings.free_bytes),
                    })
                  : t("settings.storage.size", { size: formatBytes(totalBytes) })
              }
            />
            <Group>
              <SettingRow
                label={t("settings.dataFolder")}
                description={
                  <span className="selectable-text font-mono text-[11px]">{settings.data_dir}</span>
                }
              >
                <Button size="xs" variant="secondary" onClick={() => void api.openDirectory("data")}>
                  {t("common.open")}
                </Button>
              </SettingRow>

              {settings.directories.map((directory) => (
                <SettingRow
                  key={directory.key}
                  label={
                    hasMessage(`dir.${directory.key}`)
                      ? t(`dir.${directory.key}` as MessageKey)
                      : directory.label
                  }
                  description={
                    <span className="font-mono text-[10.5px]">
                      {t("fmt.files", { count: directory.files })} · {formatBytes(directory.bytes)}
                    </span>
                  }
                >
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void api.openDirectory(directory.key)}
                  >
                    {t("common.open")}
                  </Button>
                </SettingRow>
              ))}

              <SettingRow
                label={t("settings.keepTranscriptAudio")}
                description={t("settings.keepTranscriptAudio.description")}
              >
                <Switch
                  checked={preferences.keep_transcript_audio}
                  onCheckedChange={(checked) => void savePreference({ keep_transcript_audio: checked })}
                  aria-label={t("settings.keepTranscriptAudio")}
                />
              </SettingRow>
              <SettingRow label={t("settings.reclaim")} description={t("settings.reclaim.hint")}>
                <Button size="sm" variant="secondary" disabled={busy === "cleanup"} onClick={cleanup}>
                  {t("settings.reclaim")}
                </Button>
              </SettingRow>
              <SettingRow
                label={t("settings.database")}
                description={
                  <span className="selectable-text font-mono text-[10.5px]">
                    {settings.db_path} · {formatBytes(settings.db_bytes)}
                  </span>
                }
              >
                <Badge tone="good" dot>{t("settings.databaseHealthy")}</Badge>
              </SettingRow>
            </Group>
          </>
        )}

        {category === "updates" && (
          <>
            <PaneHeading title={t("settings.updates.title")} description={t("settings.updates.description")} />
            <Group>
              <SettingRow
                label={t("settings.updates.check")}
                description={
                  update
                    ? update.newer
                      ? t("settings.updates.available", { latest: update.latest, current: update.current })
                      : t("settings.updates.upToDate", { current: update.current })
                    : t("settings.updates.looks")
                }
              >
                <div className="flex items-center gap-2">
                  {update?.newer && (
                    <Button
                      size="sm"
                      onClick={() =>
                        openExternal(update.url).catch((error: Error) => toast(error.message, "error"))
                      }
                    >
                      {t("settings.updates.downloadVersion", { version: update.latest })}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy === "update"}
                    onClick={() => void checkUpdates()}
                  >
                    <RefreshCw className="size-3.5" />
                    {busy === "update" ? t("settings.updates.checking") : t("settings.updates.checkNow")}
                  </Button>
                </div>
              </SettingRow>
              <SettingRow
                label={t("settings.updates.onStartup")}
                description={t("settings.updates.onStartup.description")}
              >
                <Switch
                  checked={autoUpdates}
                  onCheckedChange={(next) => {
                    setAutoUpdates(next);
                    setAutoCheckEnabled(next);
                  }}
                />
              </SettingRow>
            </Group>
          </>
        )}

        {category === "about" && (
          <>
            <div className="flex items-center gap-3.5 rounded-lg border border-border bg-card p-4 vc-raised">
              <BrandMark className="size-10" />
              <div>
                <h2 className="vc-heading text-base font-semibold text-foreground">
                  {t("settings.about.name")}
                </h2>
                <p className="text-xs text-muted-foreground">{t("settings.about.tagline")}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t("settings.about.description")}</p>
              </div>
            </div>

            <Notice tone="privacy" title={t("settings.about.privacyTitle")}>
              {t("settings.about.privacy")}
            </Notice>

            <div className="space-y-2">
              <h3 className="vc-micro text-muted-foreground">{t("settings.about.credits")}</h3>
              <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border bg-card">
                {ATTRIBUTIONS.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-foreground">{item.name}</div>
                      {item.credit && <div className="text-[11.5px] text-foreground">{item.credit}</div>}
                      <div className="truncate text-[11px] text-muted-foreground">
                        {t(item.role)} · {item.license}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <ExternalLink
                        href={item.licenseUrl}
                        className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                      >
                        {t("settings.about.license")}
                      </ExternalLink>
                      <ExternalLink
                        href={item.sourceUrl}
                        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        {t("settings.about.modelPage")}
                      </ExternalLink>
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("settings.about.conditions")}
              </p>
            </div>
          </>
        )}
    </SettingsLayout>
  );
}

/** Keys the hotkey can end in, as the shell spells them; null for one it can't use. */
function mainKeyOf(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return digit[1];
  const fn = /^F(\d{1,2})$/.exec(code);
  if (fn && Number(fn[1]) >= 1 && Number(fn[1]) <= 24) return `F${fn[1]}`;
  return code === "Space" ? "Space" : null;
}

const DEFAULT_HOTKEY = "Ctrl+Shift+Space";
/** What the shell calls the key with the logo: Cmd on a Mac, Super on Linux, Win on Windows. */
const META_KEY = /Mac/i.test(navigator.userAgent) ? "Cmd" : /Linux|X11/i.test(navigator.userAgent) ? "Super" : "Win";

/** Shows the hotkey; click, then press the keys you want. */
function HotkeyField({ value, onChange }: { value: string; onChange: (hotkey: string) => void }) {
  const t = useT();
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    if (!capturing) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") return setCapturing(false);
      const main = mainKeyOf(event.code);
      if (!main) return; // only modifiers so far
      const mods = [
        event.ctrlKey && "Ctrl",
        event.altKey && "Alt",
        event.shiftKey && "Shift",
        event.metaKey && META_KEY,
      ].filter(Boolean);
      setCapturing(false);
      onChange([...mods, main].join("+"));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing, onChange]);

  return (
    <div className="flex items-center gap-2">
      {capturing ? (
        <span className="rounded-md border border-primary/60 bg-secondary px-2.5 py-1 text-xs text-foreground">
          {t("dictation.hotkey.press")}
        </span>
      ) : (
        <span className="flex gap-1">
          {value.split("+").map((key, index) => (
            <kbd
              key={`${key}-${index}`}
              className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground"
            >
              {key}
            </kbd>
          ))}
        </span>
      )}
      <Button size="xs" variant="secondary" onClick={() => setCapturing((on) => !on)}>
        {t("dictation.hotkey.change")}
      </Button>
      {value !== DEFAULT_HOTKEY && !capturing && (
        <Button size="xs" variant="ghost" onClick={() => onChange(DEFAULT_HOTKEY)}>
          {t("dictation.hotkey.reset")}
        </Button>
      )}
    </div>
  );
}

/**
 * Hotkey dictation (plans/transcribe.md §4.8). The choices are saved by the
 * backend like every preference; the shell reads that file itself, so after each
 * change it is told to look again.
 */
function DictationSection({
  preferences,
  savePreference,
}: {
  preferences: Preferences;
  savePreference: (patch: Partial<Preferences>) => Promise<void>;
}) {
  const t = useT();
  const [status, setStatus] = useState<DictationStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [modelReady, setModelReady] = useState<boolean | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await dictationApi.status();
      setStatus(next);
      setProblem(next.error);
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    api
      .transcriptionEngine("parakeet")
      .then((engine) => setModelReady(engine.ready))
      .catch(() => setModelReady(null));
  }, [refreshStatus]);

  async function change(patch: Partial<Preferences>) {
    await savePreference(patch);
    try {
      await dictationApi.reload();
      setProblem(null);
    } catch (caught) {
      setProblem(String(caught));
    }
    await refreshStatus();
  }

  async function setAutostart(enabled: boolean) {
    try {
      await dictationApi.autostart(enabled);
    } catch (caught) {
      setProblem(String(caught));
    }
    await refreshStatus();
  }

  const supported = status?.supported !== false;
  const usable = isTauri() && supported;
  const problemText = problem
    ? hasMessage(`dictation.error.${problem}`)
      ? t(`dictation.error.${problem}` as MessageKey)
      : problem
    : null;

  return (
    <>
      <PaneHeading title={t("dictation.title")} description={t("dictation.description")} />
      {!isTauri() && <Notice tone="info">{t("dictation.desktopOnly")}</Notice>}
      {isTauri() && !supported && <Notice tone="info">{problemText ?? t("dictation.unsupported")}</Notice>}
      {usable && preferences.dictation_enabled && modelReady === false && (
        <Notice tone="warn">{t("dictation.needsModel")}</Notice>
      )}
      {usable && preferences.dictation_enabled && problemText && <Notice tone="bad">{problemText}</Notice>}
      {usable && preferences.dictation_enabled && status?.active && (
        <Notice tone="good">{t("dictation.howto", { hotkey: preferences.dictation_hotkey })}</Notice>
      )}
      <Group>
        <SettingRow label={t("dictation.enable")} description={t("dictation.enable.description")}>
          <Switch
            disabled={!usable}
            checked={preferences.dictation_enabled}
            onCheckedChange={(checked) => void change({ dictation_enabled: checked })}
            aria-label={t("dictation.enable")}
          />
        </SettingRow>
        <SettingRow label={t("dictation.hotkey")} description={t("dictation.hotkey.description")}>
          <HotkeyField
            value={preferences.dictation_hotkey}
            onChange={(hotkey) => usable && void change({ dictation_hotkey: hotkey })}
          />
        </SettingRow>
        <SettingRow label={t("dictation.mode")} description={t("dictation.mode.description")}>
          <OptionSelect
            className="w-64"
            size="sm"
            disabled={!usable}
            value={preferences.dictation_mode}
            onChange={(value) => void change({ dictation_mode: value as Preferences["dictation_mode"] })}
            options={[
              { value: "hold", label: t("dictation.mode.hold") },
              { value: "toggle", label: t("dictation.mode.toggle") },
            ]}
          />
        </SettingRow>
        <SettingRow label={t("dictation.insert")} description={t("dictation.insert.description")}>
          <OptionSelect
            className="w-40"
            size="sm"
            disabled={!usable}
            value={preferences.dictation_insert}
            onChange={(value) => void change({ dictation_insert: value as Preferences["dictation_insert"] })}
            options={[
              { value: "type", label: t("dictation.insert.type") },
              { value: "paste", label: t("dictation.insert.paste") },
            ]}
          />
        </SettingRow>
        <SettingRow label={t("dictation.keep")} description={t("dictation.keep.description")}>
          <Switch
            checked={preferences.dictation_keep}
            onCheckedChange={(checked) => void savePreference({ dictation_keep: checked })}
            aria-label={t("dictation.keep")}
          />
        </SettingRow>
        <SettingRow label={t("dictation.autostart")} description={t("dictation.autostart.description")}>
          <Switch
            disabled={!usable}
            checked={status?.autostart ?? false}
            onCheckedChange={(checked) => void setAutostart(checked)}
            aria-label={t("dictation.autostart")}
          />
        </SettingRow>
      </Group>
    </>
  );
}

/** The heading above a group of settings: a title and one line of context. */
function PaneHeading({ title, description }: { title: string; description?: React.ReactNode }) {
  return (
    <div>
      <h2 className="vc-heading text-base font-semibold text-foreground">{title}</h2>
      {description && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>}
    </div>
  );
}

/** One card holding a run of SettingRows, divided by hairlines. */
function Group({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cx("rounded-lg border border-border bg-card px-4", className)}>{children}</div>
  );
}

/** Desktop-style preferences: a category list beside one category's settings. */
function SettingsLayout({
  categories,
  category,
  onSelect,
  children,
}: {
  categories: readonly (typeof CATEGORIES)[number][];
  category: CategoryId;
  onSelect: (next: CategoryId) => void;
  children: React.ReactNode;
}) {
  const t = useT();
  return (
    <div className="flex h-full min-h-0">
      <PageHeader title={t("settings.title")} description={t("settings.description")} />

      <nav
        aria-label={t("settings.categories")}
        className="w-52 shrink-0 space-y-0.5 overflow-y-auto border-r border-border bg-card/40 p-2.5"
      >
        {categories.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-current={category === item.id ? "page" : undefined}
            onClick={() => onSelect(item.id)}
            className={cx(
              "flex w-full items-center gap-2.5 rounded-md border px-3 py-2 text-left text-[13px] font-medium transition-colors [&_svg]:size-4 [&_svg]:shrink-0",
              category === item.id
                ? "border-border bg-secondary text-foreground [&_svg]:text-primary"
                : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground [&_svg]:text-muted-foreground",
            )}
          >
            <item.icon />
            {t(`settings.cat.${item.id}`)}
          </button>
        ))}
      </nav>

      {/* The pane scrolls at full width; its content keeps a readable measure so
          labels and their controls don't drift apart on a wide window. */}
      <div className="min-w-0 flex-1 overflow-y-auto px-7 py-6">
        <div className="mx-auto max-w-2xl space-y-5">{children}</div>
      </div>
    </div>
  );
}

/**
 * The interface language. It lives in the browser, not the backend, so this
 * section works even while the engine is offline — which is when a readable
 * interface matters most.
 */
function GeneralSection() {
  const t = useT();
  const { preference, setPreference } = useLanguage();
  const system = LANGUAGES.find((language) => language.code === getSystemLanguage());
  return (
    <>
      <PaneHeading title={t("settings.general.title")} description={t("settings.general.description")} />
      <Group>
        <SettingRow
          label={t("settings.interfaceLanguage")}
          description={t("settings.interfaceLanguage.description")}
        >
          <OptionSelect
            className="w-56"
            value={preference}
            onChange={(value) => setPreference(value as LanguagePreference)}
            options={[
              {
                value: "system",
                label: t("settings.language.system", { language: system?.name ?? "" }),
              },
              ...LANGUAGES.map((language) => ({ value: language.code, label: language.name })),
            ]}
          />
        </SettingRow>
        <SettingRow
          label={t("settings.theme")}
          description={t("settings.theme.description")}
          className="flex-col items-stretch gap-2.5"
        >
          <ThemePicker />
        </SettingRow>
      </Group>
    </>
  );
}

/** Live colour previews; clicking one repaints the whole window at once. */
function ThemePicker() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={t("settings.theme")}>
      {THEMES.map((id) => {
        const meta = THEME_META[id];
        const active = theme === id;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={active}
            onClick={() => setTheme(id)}
            className={cx(
              "w-[8.25rem] overflow-hidden rounded-md border text-left transition-colors",
              active
                ? "border-(--vc-primary-border) bg-(--vc-primary-soft)"
                : "border-border bg-secondary hover:border-ink-500",
            )}
          >
            <span
              className="flex h-10 items-end gap-1 border-b px-2 pb-1.5"
              style={{ backgroundColor: meta.background, borderColor: meta.border }}
              aria-hidden
            >
              <span className="mr-auto h-1.5 w-6 rounded-full" style={{ backgroundColor: meta.card }} />
              <span className="h-1.5 w-3 rounded-full" style={{ backgroundColor: meta.primary }} />
              <span className="h-4 w-1 rounded-full" style={{ backgroundColor: meta.primary }} />
              <span className="size-1.5 rounded-full" style={{ backgroundColor: meta.card }} />
            </span>
            <span className="flex items-center gap-1 px-2 py-1.5">
              <span className="truncate text-[11.5px] font-medium text-foreground">
                {t(`settings.theme.${id}`)}
              </span>
              {active && <Check className="ml-auto size-3.5 shrink-0 text-primary" />}
            </span>
          </button>
        );
      })}
    </div>
  );
}
