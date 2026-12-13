import { useEffect, useRef, useState } from "react";
import { Pause, Play, Square } from "lucide-react";
import { formatDuration } from "../../lib/format";
import { cn } from "@/lib/utils";
import { useEditor } from "../store";
import { useEngine } from "../EngineContext";
import { useT } from "@/i18n";

/** How many segments make up one channel's meter. */
const SEGMENTS = 18;

export function Transport({ totalDuration }: { totalDuration: number }) {
  const t = useT();
  const editor = useEditor();
  const engine = useEngine();
  // Lit segments per channel. Quantised, so a silent passage doesn't re-render.
  const [lit, setLit] = useState<[number, number]>([0, 0]);
  const litRef = useRef(lit);

  useEffect(() => {
    let raf = 0;
    const data = new Uint8Array(engine.meters[0].fftSize);
    const read = (analyser: AnalyserNode) => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) {
        const centered = (v - 128) / 128;
        sum += centered * centered;
      }
      return Math.round(Math.min(1, Math.sqrt(sum / data.length) * 2.2) * SEGMENTS);
    };
    const loop = () => {
      const left = read(engine.meters[0]);
      const right = read(engine.meters[1]);
      if (left !== litRef.current[0] || right !== litRef.current[1]) {
        litRef.current = [left, right];
        setLit(litRef.current);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [engine.meters]);

  return (
    <div className="@container flex h-11 shrink-0 items-center justify-between gap-4 overflow-hidden border-t border-border bg-card px-3">
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => void engine.toggle()}
          aria-label={engine.playing ? t("player.pause") : t("player.play")}
          className="vc-cta flex h-7 w-9 items-center justify-center rounded-md bg-primary text-primary-foreground transition-[filter] hover:brightness-110"
        >
          {engine.playing ? (
            <Pause className="size-3.5 fill-current" />
          ) : (
            <Play className="ml-0.5 size-3.5 fill-current" />
          )}
        </button>
        <button
          type="button"
          onClick={engine.stop}
          aria-label={t("transport.stop")}
          title={t("transport.stop")}
          className="flex h-7 w-7 items-center justify-center rounded-md border border-border bg-secondary text-foreground transition-colors hover:bg-accent"
        >
          <Square className="size-3 fill-current" />
        </button>

        <div className="ml-2 flex items-baseline gap-1.5 rounded-md border border-border bg-(--vc-well) px-2.5 py-1 font-mono whitespace-nowrap tabular-nums">
          <span className="text-[13px] font-semibold text-foreground">
            {formatDuration(editor.state.playhead)}
          </span>
          <span className="text-[10.5px] text-muted-foreground">/ {formatDuration(totalDuration)}</span>
        </div>
      </div>

      <div className="flex min-w-0 items-center gap-3">
        <div className="shrink-0 space-y-0.5">
          <Meter label="L" lit={lit[0]} />
          <Meter label="R" lit={lit[1]} />
        </div>
        <span className="hidden truncate font-mono text-[9.5px] text-muted-foreground @[40rem]:inline">
          {t("transport.hints")}
        </span>
      </div>
    </div>
  );
}

function Meter({ label, lit }: { label: string; lit: number }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-2 font-mono text-[9px] text-muted-foreground">{label}</span>
      <div className="flex items-center gap-[1.5px]" aria-hidden="true">
        {Array.from({ length: SEGMENTS }, (_, index) => {
          const on = index < lit;
          const zone = index >= SEGMENTS - 2 ? "hot" : index >= SEGMENTS - 5 ? "warm" : "ok";
          return (
            <span
              key={index}
              className={cn(
                "h-2 w-[3.5px] rounded-[1px] transition-colors duration-75",
                !on && "bg-ink-800",
                on && zone === "ok" && "bg-pulse-green",
                on && zone === "warm" && "bg-warning",
                on && zone === "hot" && "bg-coral-red",
              )}
            />
          );
        })}
      </div>
    </div>
  );
}
