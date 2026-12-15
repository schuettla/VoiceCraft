import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Monitor, Users } from "lucide-react";
import { api } from "../../lib/api";
import {
  captureApi,
  listen,
  type AudioSource,
  type CaptureError,
  type CaptureStatus,
  type RecordSource,
} from "../../lib/tauri";
import { formatBytes } from "../../lib/format";
import { Dialog } from "../Dialog";
import { Field, Notice } from "../common";
import { LevelMeter, MicSettingsButton } from "./RecordingControls";
import { hasMic, silenceDetector, useCaptureError, useRecorder } from "./recorder";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useT } from "@/i18n";

const SOURCE_KEY = "voicecraft.recordSource";
const DEVICE_KEY = "voicecraft.micDevice";
const OUTPUT_KEY = "voicecraft.systemDevice";
const LIVE_KEY = "voicecraft.liveText";
const CONSENT_KEY = "voicecraft.recordingNoticeSeen";
// Separate: someone who only used the microphone hasn't yet read about system audio.
const SYSTEM_CONSENT_KEY = "voicecraft.systemRecordingNoticeSeen";
const LOW_DISK_BYTES = 2 * 1024 ** 3;

/** The device remembered last time, else the system default, else the first. */
function pick(list: AudioSource[], remembered: string | null): AudioSource | undefined {
  return (
    list.find((source) => source.id === remembered) ??
    list.find((source) => source.default) ??
    list[0]
  );
}

/** Choose what to record, see that sound arrives, and start. */
export function RecordDialog({
  onClose,
  onStarted,
  onOpenModels,
}: {
  onClose: () => void;
  onStarted: (id: string) => void;
  onOpenModels: () => void;
}) {
  const t = useT();
  const describe = useCaptureError();
  const { start } = useRecorder();
  const [inputs, setInputs] = useState<AudioSource[] | null>(null);
  const [outputs, setOutputs] = useState<AudioSource[]>([]);
  // Why computer audio is missing, or some outputs: a code from the shell.
  const [systemNote, setSystemNote] = useState<string | null>(null);
  const [source, setSource] = useState<RecordSource>(() => {
    const saved = localStorage.getItem(SOURCE_KEY);
    return saved === "system" || saved === "both" ? saved : "mic";
  });
  const [micDevice, setMicDevice] = useState<string | null>(null);
  const [systemDevice, setSystemDevice] = useState<string | null>(null);
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [systemLevel, setSystemLevel] = useState(0);
  const [silent, setSilent] = useState(false);
  const [error, setError] = useState<{ text: string; blocked: boolean } | null>(null);
  const [liveReady, setLiveReady] = useState<boolean | null>(null);
  const [liveWanted, setLiveWanted] = useState(() => localStorage.getItem(LIVE_KEY) !== "no");
  const [starting, setStarting] = useState(false);
  const [micNotice] = useState(() => !localStorage.getItem(CONSENT_KEY));
  const [systemNotice] = useState(() => !localStorage.getItem(SYSTEM_CONSENT_KEY));
  const startedRef = useRef(false);

  const fail = (raw: unknown) => {
    const text = raw instanceof Error ? raw.message : String(raw);
    setError({ text: describe(text), blocked: text.startsWith("mic_blocked") });
  };

  const noMic = inputs !== null && inputs.length === 0;
  const noOutput = inputs !== null && outputs.length === 0;
  // What a source needs; without it the choice is greyed out.
  const available = (value: RecordSource) =>
    value === "mic" ? !noMic : value === "system" ? !noOutput : !noMic && !noOutput;

  useEffect(() => {
    let alive = true;
    captureApi
      .sources()
      .then((found) => {
        if (!alive) return;
        setInputs(found.inputs);
        setOutputs(found.outputs);
        setSystemNote(found.system_note);
        setFreeBytes(found.free_bytes);
        setMicDevice(pick(found.inputs, localStorage.getItem(DEVICE_KEY))?.id ?? null);
        setSystemDevice(pick(found.outputs, localStorage.getItem(OUTPUT_KEY))?.id ?? null);
        // Whatever was used last time may not be possible today (no microphone).
        setSource((now) => {
          const ok = (value: RecordSource) =>
            value === "mic"
              ? found.inputs.length > 0
              : value === "system"
                ? found.outputs.length > 0
                : found.inputs.length > 0 && found.outputs.length > 0;
          if (ok(now)) return now;
          return ok("mic") ? "mic" : ok("system") ? "system" : now;
        });
      })
      .catch((raw) => {
        if (!alive) return;
        setInputs([]);
        fail(raw);
      });
    api
      .transcriptionEngine("parakeet")
      .then((engine) => alive && setLiveReady(engine.ready))
      .catch(() => alive && setLiveReady(false));
    return () => {
      alive = false;
    };
    // Once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ready =
    inputs !== null &&
    (!hasMic(source) || micDevice !== null) &&
    (source === "mic" || systemDevice !== null);

  // The level meters of the chosen devices.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const unlisten: (() => void)[] = [];
    const keep = (off: () => void) => (alive ? unlisten.push(off) : off());
    const quiet = silenceDetector();
    setError(null);
    setSilent(false);
    void listen<CaptureStatus>("capture:level", (status) => {
      if (status.id) return;
      setMicLevel(status.mic_level);
      setSystemLevel(status.system_level);
      setSilent(quiet(status));
    }).then(keep);
    void listen<CaptureError>("capture:error", ({ id, code }) => !id && fail(code)).then(keep);
    void captureApi.monitor(source, micDevice, systemDevice).catch((raw) => alive && fail(raw));
    return () => {
      alive = false;
      unlisten.forEach((off) => off());
      setMicLevel(0);
      setSystemLevel(0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, source, micDevice, systemDevice]);

  // Only on closing: opening another device replaces the meter by itself, and a
  // stop sent along with it could arrive second. Starting takes the device over.
  useEffect(
    () => () => {
      if (!startedRef.current) void captureApi.monitorStop().catch(() => undefined);
    },
    [],
  );

  const live = liveWanted && !!liveReady;
  const consent = source === "mic" ? micNotice : systemNotice;

  async function record() {
    setStarting(true);
    startedRef.current = true;
    try {
      localStorage.setItem(SOURCE_KEY, source);
      localStorage.setItem(CONSENT_KEY, "yes");
      if (source !== "mic") localStorage.setItem(SYSTEM_CONSENT_KEY, "yes");
      if (micDevice) localStorage.setItem(DEVICE_KEY, micDevice);
      if (systemDevice) localStorage.setItem(OUTPUT_KEY, systemDevice);
      if (liveReady) localStorage.setItem(LIVE_KEY, liveWanted ? "yes" : "no");
      // A default device is left unnamed, so the recording follows it if it changes
      // (a headset switching the default output, say).
      const mic = inputs?.find((item) => item.id === micDevice);
      const output = outputs.find((item) => item.id === systemDevice);
      const id = await start(
        source,
        mic?.default ? null : micDevice,
        output?.default ? null : systemDevice,
        live,
      );
      onStarted(id);
      onClose();
    } catch (raw) {
      startedRef.current = false;
      setError({ text: (raw as Error).message, blocked: false });
      setStarting(false);
    }
  }

  const picker = (
    value: string | null,
    onChange: (id: string) => void,
    list: AudioSource[],
    label: string,
    level: number,
    levelLabel: string,
  ) => (
    <div className="space-y-2">
      <Select value={value ?? ""} onValueChange={onChange}>
        <SelectTrigger className="w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {list.map((item) => (
            <SelectItem key={item.id} value={item.id}>
              {item.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <LevelMeter level={level} label={levelLabel} />
    </div>
  );

  return (
    <Dialog
      title={t("transcribe.record.dialog")}
      onClose={onClose}
      className="sm:max-w-md"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" disabled={!ready || starting || liveReady === null} onClick={() => void record()}>
            {starting ? <Loader2 className="size-3.5 animate-spin" /> : <span className="size-2 rounded-full bg-destructive" />}
            {t("transcribe.record.start")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <Notice tone="bad" action={error.blocked ? <MicSettingsButton /> : undefined}>
            {error.text}
          </Notice>
        )}

        <Field label={t("transcribe.record.source")}>
          <div className="space-y-1.5">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={source}
              // Clicking the chosen one again would clear it.
              onValueChange={(value) => value && setSource(value as RecordSource)}
              aria-label={t("transcribe.record.source")}
              className="w-full"
            >
              <ToggleGroupItem value="mic" disabled={!available("mic")} className="flex-1 gap-1.5">
                <Mic className="size-3.5" />
                {t("transcribe.record.source.mic")}
              </ToggleGroupItem>
              <ToggleGroupItem value="system" disabled={!available("system")} className="flex-1 gap-1.5">
                <Monitor className="size-3.5" />
                {t("transcribe.record.source.system")}
              </ToggleGroupItem>
              <ToggleGroupItem value="both" disabled={!available("both")} className="flex-1 gap-1.5">
                <Users className="size-3.5" />
                {t("transcribe.record.source.both")}
              </ToggleGroupItem>
            </ToggleGroup>
            <p className="text-[11px] leading-snug text-muted-foreground">
              {t(`transcribe.record.source.${source}.hint`)}
            </p>
          </div>
        </Field>

        {noMic && !noOutput && <Notice tone="info">{t("transcribe.record.noMic")}</Notice>}
        {noOutput && !noMic && (
          <Notice tone="info">{systemNote ? describe(systemNote) : t("transcribe.record.noOutput")}</Notice>
        )}
        {systemNote && !noOutput && <Notice tone="info">{describe(systemNote)}</Notice>}

        {hasMic(source) && inputs && inputs.length > 0 && (
          <Field label={t("transcribe.record.device")}>
            <div className="space-y-2">
              {picker(
                micDevice,
                setMicDevice,
                inputs,
                t("transcribe.record.device"),
                micLevel,
                t("transcribe.record.level.mic"),
              )}
              {silent && !error && (
                <Notice tone="warn" action={<MicSettingsButton />}>
                  {t("transcribe.record.silent")}
                </Notice>
              )}
            </div>
          </Field>
        )}

        {source !== "mic" && outputs.length > 0 && (
          <Field label={t("transcribe.record.device.system")}>
            <div className="space-y-1.5">
              {picker(
                systemDevice,
                setSystemDevice,
                outputs,
                t("transcribe.record.device.system"),
                systemLevel,
                t("transcribe.record.level.system"),
              )}
              <p className="text-[11px] leading-snug text-muted-foreground">
                {t("transcribe.record.device.system.hint")}
              </p>
            </div>
          </Field>
        )}

        {source === "both" && <Notice tone="info">{t("transcribe.record.headphones")}</Notice>}

        <div className="space-y-1.5">
          <label className="flex items-center gap-2 text-[12.5px] text-foreground">
            <Checkbox
              checked={live}
              disabled={!liveReady}
              onCheckedChange={(value) => setLiveWanted(value === true)}
            />
            {t("transcribe.record.live")}
          </label>
          <p className="text-[11px] leading-snug text-muted-foreground">
            {liveReady === false
              ? t("transcribe.record.live.missing")
              : live
                ? t("transcribe.record.live.languages")
                : t("transcribe.record.later")}
          </p>
          {liveReady === false && (
            <Button size="xs" variant="secondary" onClick={onOpenModels}>
              {t("gate.downloadModel")}
            </Button>
          )}
        </div>

        {freeBytes !== null && freeBytes < LOW_DISK_BYTES && (
          <Notice tone="warn">
            {t(source === "both" ? "transcribe.record.lowDisk.both" : "transcribe.record.lowDisk", {
              size: formatBytes(freeBytes),
            })}
          </Notice>
        )}
        {consent && (
          <Notice tone="info">
            {t(source === "mic" ? "transcribe.record.consent" : "transcribe.record.consent.system")}
          </Notice>
        )}
      </div>
    </Dialog>
  );
}
