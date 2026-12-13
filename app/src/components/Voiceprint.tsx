import { cn } from "@/lib/utils";

/* A small acoustic glyph derived from a voice's id and name, so each voice is
 * recognisable at a glance. Purely decorative — it says nothing about the audio. */

const HUES = [36, 162, 194, 266, 18, 145, 212, 46];

function signature(seed: string): { hue: number; bars: number[] } {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619) >>> 0;
  }
  let state = hash;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const bars = Array.from(
    { length: 7 },
    (_, i) => (0.28 + random() * 0.52) * (1 - Math.abs(i - 3) / 4),
  );
  return { hue: HUES[hash % HUES.length], bars };
}

const SIZE = { sm: 26, md: 34, lg: 42 } as const;

export function Voiceprint({
  id,
  name,
  size = "md",
  active = false,
}: {
  id: string;
  name: string;
  size?: keyof typeof SIZE;
  active?: boolean;
}) {
  const { hue, bars } = signature(`${id}:${name}`);
  const second = (hue + 28) % 360;
  return (
    <div
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden rounded-md border",
        active && "border-primary",
      )}
      data-slot="voice-avatar"
      style={{
        width: SIZE[size],
        height: SIZE[size],
        background: `linear-gradient(145deg, hsla(${hue}, 52%, 22%, 0.42), hsla(${second}, 45%, 12%, 0.72))`,
      }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 36 36" className="size-full">
        <circle cx="18" cy="18" r="13" fill="none" stroke={`hsla(${hue}, 78%, 68%, 0.18)`} strokeWidth="0.9" />
        {bars.map((value, i) => {
          const h = Math.max(4, value * 22);
          return (
            <rect
              key={i}
              x={6 + i * 3.8}
              y={18 - h / 2}
              width="2.2"
              height={h}
              rx="1.1"
              fill={`hsla(${i % 2 === 0 ? hue : second}, 82%, 70%, 0.9)`}
            />
          );
        })}
      </svg>
    </div>
  );
}
