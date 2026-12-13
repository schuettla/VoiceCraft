import { useEffect, useRef, useState } from "react";
import { getPeaks } from "@/editor/peaks";
import type { SourceRef } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Peaks per second worth fetching for a thumbnail-sized waveform. */
const RESOLUTION = 25;

/** Fold the backend's min/max pairs into `bars` amplitudes, loudest first scaled to 1. */
function toBars(data: Int8Array, bars: number): number[] {
  const pairs = Math.floor(data.length / 2);
  if (pairs === 0) return [];
  const count = Math.min(bars, pairs);
  const out = Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * pairs) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * pairs) / count));
    let peak = 0;
    for (let j = from; j < to; j += 1) {
      peak = Math.max(peak, Math.abs(data[j * 2]), Math.abs(data[j * 2 + 1]));
    }
    return peak;
  });
  const top = Math.max(1, ...out);
  return out.map((value) => value / top);
}

/**
 * A dual-sided bar waveform of a generation or asset, with the played part
 * lit. Draws nothing until the peaks arrive (or if the backend can't give any).
 */
export function PeakStrip({
  source,
  progress = 0,
  bars = 96,
  height = 24,
  color = "var(--vc-wave-active)",
  className,
}: {
  source: SourceRef;
  /** 0…1 of the clip already played. */
  progress?: number;
  bars?: number;
  height?: number;
  color?: string;
  className?: string;
}) {
  const [values, setValues] = useState<number[]>([]);
  const { generation_id, asset_id } = source;
  const ref = useRef<SVGSVGElement>(null);
  // A long list only asks for the waveforms that have been scrolled to.
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const observer = new IntersectionObserver(
      (entries) => entries.some((entry) => entry.isIntersecting) && setSeen(true),
      { rootMargin: "200px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [seen]);

  useEffect(() => {
    if (!seen) return;
    let current = true;
    setValues([]);
    getPeaks({ generation_id, asset_id }, RESOLUTION)
      .then((data) => current && setValues(toBars(data.peaks, bars)))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [generation_id, asset_id, bars, seen]);

  return (
    <svg
      data-slot="peaks"
      ref={ref}
      viewBox={`0 0 ${Math.max(1, values.length) * 4} ${height}`}
      preserveAspectRatio="none"
      className={cn("block w-full overflow-hidden", className)}
      style={{ height }}
      aria-hidden="true"
    >
      {values.map((amp, i) => {
        const bar = Math.max(2, amp * (height - 2));
        const played = progress > 0 && i / values.length <= progress;
        return (
          <rect
            key={i}
            x={i * 4 + 0.75}
            y={(height - bar) / 2}
            width={2.3}
            height={bar}
            rx={1}
            fill={played ? color : "var(--vc-wave-idle)"}
            opacity={played ? 0.96 : 0.72}
          />
        );
      })}
    </svg>
  );
}
