import { cn } from "@/lib/utils";

/* A deterministic acoustic mark for a voice: seven bars in a tinted tile,
 * derived from the profile id so the same voice always looks the same.
 * Purely decorative — it says nothing about the audio. */

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const PALETTE = [
  { fg: "var(--primary)", bg: "var(--primary-soft)" },
  { fg: "var(--color-signal-teal)", bg: "color-mix(in srgb, var(--color-signal-teal) 15%, transparent)" },
  { fg: "var(--color-lavender)", bg: "color-mix(in srgb, var(--color-lavender) 15%, transparent)" },
  { fg: "var(--color-pulse-green)", bg: "color-mix(in srgb, var(--color-pulse-green) 15%, transparent)" },
  { fg: "var(--color-warning)", bg: "color-mix(in srgb, var(--color-warning) 15%, transparent)" },
];

export function VoiceAvatar({
  seed,
  size = 36,
  className,
}: {
  /** The profile id (or its name when there is no id yet). */
  seed: string;
  size?: number;
  className?: string;
}) {
  const hash = hashString(seed || "voice");
  const swatch = PALETTE[hash % PALETTE.length];
  const bars = [0, 1, 2, 3, 4, 5, 6].map((index) => {
    const value = ((hash >>> (index * 3)) & 15) / 15;
    const symmetric = 1 - Math.abs(index - 3) * 0.18;
    return Math.max(0.22, Math.min(0.92, (0.35 + value * 0.65) * symmetric));
  });

  return (
    <div
      data-slot="voice-avatar"
      style={{
        width: size,
        height: size,
        background: swatch.bg,
        borderColor: `color-mix(in srgb, ${swatch.fg} 35%, transparent)`,
      }}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md border",
        className,
      )}
      aria-hidden="true"
    >
      <svg viewBox="0 0 28 28" className="h-[74%] w-[74%]">
        {bars.map((bar, index) => {
          const height = bar * 20;
          return (
            <rect
              key={index}
              x={2.5 + index * 3.4}
              y={(28 - height) / 2}
              width={2}
              height={height}
              rx={1}
              fill={swatch.fg}
              opacity={index === 3 ? 1 : 0.72 + (index % 2) * 0.14}
            />
          );
        })}
      </svg>
    </div>
  );
}
