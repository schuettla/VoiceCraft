import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

/* ============================================================================
   Hand-drawn Studio Artifacts (inline SVG — offline, direction-aware via vars)
   ============================================================================ */

/** Tape machine deck with two reels — used for "no clips yet" moments. */
export function TapeReelArt({ className }: { className?: string }) {
  const spokes = [0, 60, 120];
  return (
    <svg
      viewBox="0 0 240 140"
      className={cn("w-full h-auto", className)}
      aria-hidden="true"
    >
      {/* Deck plate */}
      <rect
        x="6"
        y="8"
        width="228"
        height="124"
        rx="14"
        fill="var(--vc-well)"
        stroke="var(--border)"
      />
      <rect
        x="16"
        y="18"
        width="208"
        height="104"
        rx="10"
        fill="var(--card)"
        stroke="var(--color-ink-800)"
      />

      {/* Left reel */}
      <g transform="translate(74,70)">
        <circle r="40" fill="var(--color-ink-900)" stroke="var(--color-ink-700)" strokeWidth="2" />
        <circle r="31" fill="none" stroke="var(--primary)" strokeOpacity="0.5" strokeWidth="2" />
        <circle r="22" fill="var(--vc-well)" stroke="var(--color-ink-700)" />
        {spokes.map((deg) => (
          <rect
            key={deg}
            x="-3.5"
            y="-30"
            width="7"
            height="24"
            rx="3.5"
            fill="var(--primary)"
            fillOpacity="0.85"
            transform={`rotate(${deg})`}
          />
        ))}
        <circle r="7" fill="var(--primary)" />
      </g>

      {/* Right reel */}
      <g transform="translate(172,70)">
        <circle r="30" fill="var(--color-ink-900)" stroke="var(--color-ink-700)" strokeWidth="2" />
        <circle r="23" fill="none" stroke="var(--color-signal-teal)" strokeOpacity="0.55" strokeWidth="2" />
        {spokes.map((deg) => (
          <rect
            key={deg}
            x="-3"
            y="-22"
            width="6"
            height="17"
            rx="3"
            fill="var(--color-signal-teal)"
            fillOpacity="0.8"
            transform={`rotate(${deg + 30})`}
          />
        ))}
        <circle r="6" fill="var(--color-signal-teal)" />
      </g>

      {/* Tape path across the heads */}
      <path
        d="M74 22 C 104 34, 142 34, 172 30"
        fill="none"
        stroke="var(--color-ink-500)"
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <path
        d="M74 118 C 104 108, 142 108, 172 112"
        fill="none"
        stroke="var(--color-ink-600)"
        strokeWidth="3.5"
        strokeLinecap="round"
      />

      {/* Head block + cue lamp */}
      <rect x="110" y="60" width="26" height="22" rx="4" fill="var(--color-ink-800)" stroke="var(--color-ink-600)" />
      <circle cx="123" cy="71" r="3.5" fill="var(--primary)" />
    </svg>
  );
}

/** VU meter with needle — used for Library / measurement moments. */
export function VuMeterArt({ className }: { className?: string }) {
  const ticks = Array.from({ length: 9 }, (_, i) => -62 + i * 15.5);
  return (
    <svg
      viewBox="0 0 240 140"
      className={cn("w-full h-auto", className)}
      aria-hidden="true"
    >
      <rect x="6" y="8" width="228" height="124" rx="14" fill="var(--vc-well)" stroke="var(--border)" />
      <rect x="18" y="20" width="204" height="100" rx="10" fill="var(--card)" stroke="var(--color-ink-800)" />

      {/* Scale arc */}
      <path
        d="M48 100 A 76 76 0 0 1 192 100"
        fill="none"
        stroke="var(--color-ink-600)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M150 42 A 76 76 0 0 1 192 100"
        fill="none"
        stroke="var(--color-warning)"
        strokeWidth="3"
        strokeLinecap="round"
      />

      {/* Tick marks */}
      {ticks.map((deg, i) => (
        <line
          key={deg}
          x1="120"
          y1="34"
          x2="120"
          y2={i % 2 === 0 ? 44 : 40}
          stroke={i > 5 ? "var(--color-warning)" : "var(--color-ink-500)"}
          strokeWidth={i % 2 === 0 ? 2 : 1.4}
          transform={`rotate(${deg} 120 100)`}
        />
      ))}

      {/* Needle */}
      <g transform="rotate(28 120 100)">
        <line x1="120" y1="100" x2="120" y2="44" stroke="var(--primary)" strokeWidth="3" strokeLinecap="round" />
      </g>
      <circle cx="120" cy="100" r="9" fill="var(--color-ink-800)" stroke="var(--primary)" strokeWidth="2" />
      <circle cx="120" cy="100" r="3" fill="var(--primary)" />
    </svg>
  );
}

/** Condenser microphone with acoustic rings — used for voice empty states. */
export function MicArt({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 240 140"
      className={cn("w-full h-auto", className)}
      aria-hidden="true"
    >
      <rect x="6" y="8" width="228" height="124" rx="14" fill="var(--vc-well)" stroke="var(--border)" />

      {/* Acoustic rings */}
      {[26, 40, 54].map((r, i) => (
        <path
          key={r}
          d={`M ${120 + r} 70 A ${r} ${r} 0 0 1 ${120 - r} 70`}
          fill="none"
          stroke="var(--primary)"
          strokeOpacity={0.42 - i * 0.11}
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      ))}

      {/* Mic body */}
      <rect x="102" y="36" width="36" height="56" rx="18" fill="var(--card)" stroke="var(--primary)" strokeWidth="2.5" />
      {[46, 54, 62, 70].map((y) => (
        <line key={y} x1="108" y1={y} x2="132" y2={y} stroke="var(--color-ink-500)" strokeWidth="2" strokeLinecap="round" />
      ))}

      {/* Shock mount + stand */}
      <path d="M100 62 L 88 62" stroke="var(--color-ink-500)" strokeWidth="3" strokeLinecap="round" />
      <path d="M140 62 L 152 62" stroke="var(--color-ink-500)" strokeWidth="3" strokeLinecap="round" />
      <line x1="120" y1="92" x2="120" y2="118" stroke="var(--color-ink-500)" strokeWidth="3.5" strokeLinecap="round" />
      <rect x="100" y="116" width="40" height="6" rx="3" fill="var(--color-ink-700)" />

      {/* Cue lamp */}
      <circle cx="120" cy="28" r="4" fill="var(--color-pulse-green)" />
    </svg>
  );
}

/** Fader bank — used for setup / system moments. */
export function FaderBankArt({ className }: { className?: string }) {
  const faders = [
    { x: 78, knob: 52, color: "var(--primary)" },
    { x: 120, knob: 84, color: "var(--color-signal-teal)" },
    { x: 162, knob: 36, color: "var(--color-lavender)" },
  ];
  return (
    <svg
      viewBox="0 0 240 140"
      className={cn("w-full h-auto", className)}
      aria-hidden="true"
    >
      <rect x="6" y="8" width="228" height="124" rx="14" fill="var(--vc-well)" stroke="var(--border)" />
      <rect x="18" y="20" width="204" height="100" rx="10" fill="var(--card)" stroke="var(--color-ink-800)" />

      {faders.map((f) => (
        <g key={f.x}>
          <rect x={f.x - 3} y="34" width="6" height="72" rx="3" fill="var(--color-ink-900)" stroke="var(--color-ink-700)" />
          {[42, 56, 70, 84, 98].map((y) => (
            <line key={y} x1={f.x + 12} y1={y} x2={f.x + 20} y2={y} stroke="var(--color-ink-600)" strokeWidth="1.6" strokeLinecap="round" />
          ))}
          <rect x={f.x - 11} y={f.knob} width="22" height="13" rx="4" fill="var(--color-ink-800)" stroke={f.color} strokeWidth="2" />
          <line x1={f.x - 6} y1={f.knob + 6.5} x2={f.x + 6} y2={f.knob + 6.5} stroke={f.color} strokeWidth="2" strokeLinecap="round" />
        </g>
      ))}
    </svg>
  );
}

/* ============================================================================
   Signal Path Strip — signature "outboard patchbay" console row
   ============================================================================ */
interface SignalPathStripProps {
  source: string;
  processor: string;
  output: string;
  words: number;
  estimateSec: number;
  className?: string;
}

export function SignalPathStrip({
  source,
  processor,
  output,
  words,
  estimateSec,
  className,
}: SignalPathStripProps) {
  const t = useT();
  const stages = [
    { label: t("signal.source"), value: source, color: "var(--primary)" },
    { label: t("signal.engine"), value: processor, color: "var(--color-pulse-green)" },
    { label: t("signal.output"), value: output, color: "var(--color-signal-teal)" },
  ];

  return (
    <div
      className={cn(
        "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--vc-well)] px-3 py-2 shadow-[inset_0_1px_0_var(--vc-bevel)]",
        className
      )}
    >
      <div className="flex items-center gap-2 overflow-hidden">
        {stages.map((stage, idx) => (
          <div key={stage.label} className="flex items-center gap-2 min-w-0">
            {idx > 0 && (
              <span className="text-[10px] text-[var(--color-ink-600)] shrink-0">
                ▸
              </span>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-1">
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: stage.color }}
                />
                <span className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[var(--color-ink-500)]">
                  {stage.label}
                </span>
              </div>
              <div className="text-[11.5px] font-medium text-[var(--color-ink-200)] truncate leading-tight">
                {stage.value}
              </div>
            </div>
          </div>
        ))}

        <div className="ml-auto shrink-0 text-right border-l border-[var(--border)] pl-2.5">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[var(--color-ink-500)]">
            {t("signal.estimated")}
          </div>
          <div className="vc-mono text-[11.5px] font-semibold text-[var(--primary)] leading-tight">
            {t("signal.words", { count: words })} · ≈{Math.floor(estimateSec / 60)}:
            {String(Math.round(estimateSec % 60)).padStart(2, "0")}
          </div>
        </div>
      </div>
    </div>
  );
}
