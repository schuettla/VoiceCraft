import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { fileUrl } from "../lib/api";
import { formatDuration } from "../lib/format";
import { Pause, Play, Volume2, VolumeX, X } from "lucide-react";
import type { SourceRef } from "../lib/types";
import { PeakStrip } from "./PeakStrip";
import { IconButton } from "./common";
import { Slider } from "@/components/ui/slider";
import { useT } from "@/i18n";

/* One <audio> element for the whole app.
 *
 * Every list row plays through this shared transport instead of embedding its
 * own <audio controls>. That keeps rows dense and scannable, gives one
 * consistent set of controls, and means starting a new clip stops the last one.
 */

export type Track = {
  /** Stable id — a generation id, asset id, or any unique string. */
  id: string;
  /** Managed file path (not a URL); the bar resolves it through the backend. */
  path: string;
  title: string;
  subtitle?: string;
  /** Where the backend finds its waveform; without it the bar shows a plain slider. */
  source?: SourceRef;
};

type AudioContextValue = {
  track: Track | null;
  playing: boolean;
  /** Current position and length in seconds (0 until metadata loads). */
  time: number;
  duration: number;
  /** Load a track and start it. Same id again just toggles play/pause. */
  play: (track: Track) => void;
  /** Play `track` from `seconds` on, whether or not it is already loaded. */
  playAt: (track: Track, seconds: number) => void;
  toggle: () => void;
  seek: (seconds: number) => void;
  stop: () => void;
  muted: boolean;
  toggleMute: () => void;
};

const AudioCtx = createContext<AudioContextValue | null>(null);

export function useAudio(): AudioContextValue {
  const value = useContext(AudioCtx);
  if (!value) throw new Error("useAudio must be used inside <AudioProvider>");
  return value;
}

export function AudioProvider({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  if (ref.current === null && typeof Audio !== "undefined") {
    ref.current = new Audio();
    ref.current.preload = "metadata";
  }

  const [track, setTrack] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);

  const toggleMute = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.muted = !el.muted;
    setMuted(el.muted);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onTime = () => setTime(el.currentTime);
    const onMeta = () =>
      setDuration(Number.isFinite(el.duration) ? el.duration : 0);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnd = () => {
      setPlaying(false);
      setTime(0);
    };
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("loadedmetadata", onMeta);
    el.addEventListener("durationchange", onMeta);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onEnd);
    return () => {
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("durationchange", onMeta);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onEnd);
    };
  }, []);

  const play = useCallback(
    (next: Track) => {
      const el = ref.current;
      if (!el) return;
      if (track?.id === next.id && track.path === next.path) {
        if (el.paused) void el.play().catch(() => undefined);
        else el.pause();
        return;
      }
      setTrack(next);
      setTime(0);
      setDuration(0);
      el.src = fileUrl(next.path);
      el.currentTime = 0;
      void el.play().catch(() => undefined);
    },
    [track],
  );

  const playAt = useCallback(
    (next: Track, seconds: number) => {
      const el = ref.current;
      if (!el) return;
      // The path is compared too: a transcript's audio can move to a new file.
      if (track?.id !== next.id || track.path !== next.path) {
        setTrack(next);
        setDuration(0);
        el.src = fileUrl(next.path);
      }
      // Before the metadata is in, this sets where playback will start.
      el.currentTime = seconds;
      setTime(seconds);
      void el.play().catch(() => undefined);
    },
    [track],
  );

  const toggle = useCallback(() => {
    const el = ref.current;
    if (!el || !track) return;
    if (el.paused) void el.play().catch(() => undefined);
    else el.pause();
  }, [track]);

  const seek = useCallback((seconds: number) => {
    const el = ref.current;
    if (!el) return;
    el.currentTime = seconds;
    setTime(seconds);
  }, []);

  const stop = useCallback(() => {
    const el = ref.current;
    if (el) {
      el.pause();
      el.removeAttribute("src");
      el.load();
    }
    setTrack(null);
    setPlaying(false);
    setTime(0);
    setDuration(0);
  }, []);

  const value = useMemo(
    () => ({ track, playing, time, duration, play, playAt, toggle, seek, stop, muted, toggleMute }),
    [track, playing, time, duration, play, playAt, toggle, seek, stop, muted, toggleMute],
  );

  return (
    <AudioCtx.Provider value={value}>{children}</AudioCtx.Provider>
  );
}


/** The persistent player. Lives in the shell's layout flow (not fixed over the
 * content), so pages never need bottom padding to clear it. */
export function PlayerDock() {
  const t = useT();
  const { track, playing, time, duration, toggle, seek, stop, muted, toggleMute } = useAudio();
  if (!track) return null;
  const progress = duration > 0 ? Math.max(0, Math.min(1, time / duration)) : 0;
  const slider = (
    <Slider
      className={track.source ? "absolute inset-0 h-full opacity-0" : "min-w-0 flex-1"}
      value={[Math.min(time, duration || 0)]}
      max={duration > 0 ? duration : 1}
      step={0.05}
      disabled={duration <= 0}
      onValueChange={([next]) => seek(next)}
      aria-label={t("player.seek")}
    />
  );

  return (
    <div className="flex h-13 shrink-0 items-center gap-4 border-t border-border bg-card px-4 vc-raised">
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? t("player.pause") : t("player.play")}
        className="vc-cta flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition hover:brightness-110 active:brightness-95"
      >
        {playing ? (
          <Pause className="size-3.5 fill-current" />
        ) : (
          <Play className="size-3.5 translate-x-px fill-current" />
        )}
      </button>

      <div className="w-52 min-w-0 shrink-0 max-lg:w-40">
        <p className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-foreground">
          <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
          <span className="truncate">{track.title}</span>
        </p>
        {track.subtitle && (
          <p className="mt-0.5 truncate pl-3 text-[11px] text-muted-foreground">{track.subtitle}</p>
        )}
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="vc-mono w-10 shrink-0 text-right text-[11.5px] text-ink-300">
          {formatDuration(time)}
        </span>
        {track.source ? (
          <div className="relative flex h-9 min-w-0 flex-1 items-center overflow-hidden px-1">
            <PeakStrip source={track.source} progress={progress} bars={160} />
            <div
              className="pointer-events-none absolute top-1 bottom-1 w-px bg-card-foreground"
              style={{ left: `calc(8px + (100% - 16px) * ${progress})` }}
            />
            {slider}
          </div>
        ) : (
          slider
        )}
        <span className="vc-mono w-10 shrink-0 text-[11.5px] text-muted-foreground">
          {formatDuration(duration)}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <IconButton label={muted ? t("player.unmute") : t("player.mute")} onClick={toggleMute} active={muted}>
          {muted ? <VolumeX /> : <Volume2 />}
        </IconButton>
        <IconButton label={t("player.close")} onClick={stop}>
          <X />
        </IconButton>
      </div>
    </div>
  );
}
