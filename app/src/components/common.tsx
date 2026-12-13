import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Info, ShieldCheck, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/* Thin compositions over shadcn primitives — the handful of patterns the app
 * repeats everywhere, so pages stay declarative and consistent. */

export const cx = cn;

/* ------------------------------------------------------------------ layout */

/** Height of the window's top row (sidebar header + page bar), so hairlines line up. */
export const TOOLBAR_H = "h-12";

/** The element in the shell's top row that the current page's header renders into. */
export const PageBarSlot = createContext<HTMLElement | null>(null);

/**
 * The page's bar: title, a one-line hint, optional inline controls (`children`)
 * and the page actions. It is portalled into the window's top row — which on
 * Windows is also the title bar — so pages never draw their own header strip.
 * Empty space and the title are a window drag region.
 */
export function PageHeader({
  title,
  description,
  leading,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** A control before the title (the editor's project switcher). */
  leading?: ReactNode;
  actions?: ReactNode;
  /** Controls shown right after the title (e.g. the page's primary switch). */
  children?: ReactNode;
  className?: string;
}) {
  const slot = useContext(PageBarSlot);
  const bar = (
    <div
      data-tauri-drag-region
      className={cn("flex h-full min-w-0 flex-1 items-center gap-3 pl-4 pr-3", className)}
    >
      {leading && <div className="flex shrink-0 items-center gap-1.5">{leading}</div>}
      <div className="pointer-events-none flex min-w-0 shrink items-baseline gap-2.5">
        <h1 data-slot="page-title" className="vc-heading shrink-0 text-[14px] font-semibold text-foreground">{title}</h1>
        {description && (
          <p className="hidden min-w-0 truncate text-xs text-muted-foreground xl:block">{description}</p>
        )}
      </div>
      {children && <div className="flex min-w-0 items-center gap-1.5">{children}</div>}
      <div data-tauri-drag-region className="h-full min-w-4 flex-1" />
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
  if (slot) return createPortal(bar, slot);
  // Outside the shell (no top row to render into): a plain bar in the flow.
  return <div className={cn("mb-5 flex border-b", TOOLBAR_H)}>{bar}</div>;
}

/** A titled block of a page — separated by whitespace, not a bordered box. */
export function Section({
  title,
  description,
  actions,
  children,
  className,
}: {
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("space-y-2.5", className)}>
      {(title || actions) && (
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            {title && <h2 className="vc-micro text-muted-foreground">{title}</h2>}
            {description && (
              <p className="mt-1 text-xs text-muted-foreground/85">{description}</p>
            )}
          </div>
          {actions && <div className="shrink-0">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** One row of a settings-style list: label + help on the left, control on the right. */
export function SettingRow({
  label,
  description,
  children,
  className,
}: {
  label: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-6 border-b border-border/70 py-3 last:border-b-0",
        className,
      )}
    >
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-foreground">{label}</div>
        {description && (
          <p className="mt-0.5 max-w-xl text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/* ---------------------------------------------------------------- controls */

export function Field({
  label,
  hint,
  meta,
  right,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  /** A technical value on the label line (a count, a length): mono and quiet. */
  meta?: ReactNode;
  /** Shown at the end of the label line (a status badge). */
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid content-start gap-1.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <Label className="text-[11.5px] font-medium text-ink-200">{label}</Label>
        {meta !== undefined && (
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{meta}</span>
        )}
        {right}
      </div>
      {children}
      {hint && <p className="text-[11px] leading-snug text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Option list in a shadcn Select — replaces the native `<select>`. */
export function OptionSelect({
  value,
  onChange,
  options,
  placeholder,
  disabled,
  className,
  size = "default",
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: ReactNode; disabled?: boolean }[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  size?: "sm" | "default";
}) {
  return (
    <Select value={value || undefined} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger size={size} className={cn("w-full", className)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Single-choice segmented control — a recessed rail of tabs that can't be emptied. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className,
  itemClassName,
  size = "md",
}: {
  options: { value: T; label: ReactNode; icon?: ReactNode; badge?: number | string }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  itemClassName?: string;
  size?: "sm" | "md";
}) {
  return (
    <div
      role="tablist"
      data-slot="segmented"
      className={cn(
        "inline-flex items-center gap-0.5 rounded-md border border-border bg-(--vc-well) p-0.5",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[calc(var(--radius)-2px)] border font-medium transition-colors duration-100 [&_svg]:size-3.5 [&_svg]:shrink-0",
              size === "sm" ? "h-6 px-2 text-[11.5px]" : "h-7 px-3 text-[12.5px]",
              active
                ? "border-border/90 bg-(--segmented-active) text-foreground shadow-xs"
                : "border-transparent text-muted-foreground hover:text-foreground",
              itemClassName,
            )}
          >
            {option.icon && (
              <span className={cn("shrink-0", active && "text-primary")}>{option.icon}</span>
            )}
            <span>{option.label}</span>
            {option.badge !== undefined && (
              <span
                className={cn(
                  "rounded-xs px-1 font-mono text-[10px] tabular-nums",
                  active ? "bg-(--vc-primary-soft) text-primary" : "text-muted-foreground/80",
                )}
              >
                {option.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Icon-only button with a tooltip — row-level and toolbar actions. */
export function IconButton({
  label,
  className,
  size = "icon-sm",
  variant = "ghost",
  active,
  ...props
}: {
  label: string;
  size?: React.ComponentProps<typeof Button>["size"];
  variant?: React.ComponentProps<typeof Button>["variant"];
  /** A toggle that is on. */
  active?: boolean;
} & Omit<React.ComponentProps<"button">, "size">) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={variant}
          size={size}
          aria-label={label}
          aria-pressed={active}
          className={cn(
            "text-muted-foreground hover:text-foreground",
            active && "bg-(--vc-primary-soft) text-primary hover:bg-(--vc-primary-soft) hover:text-primary",
            className,
          )}
          {...props}
        />
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/* ---------------------------------------------------------------- feedback */

type Tone = "neutral" | "good" | "warn" | "bad" | "busy" | "teal" | "lavender";

const TONES: Record<Tone, string> = {
  neutral: "border-border bg-secondary text-muted-foreground",
  good: "border-pulse-green/30 bg-pulse-green/12 text-pulse-green",
  warn: "border-warning/30 bg-warning/12 text-warning",
  bad: "border-coral-red/30 bg-coral-red/12 text-coral-red",
  busy: "border-(--vc-primary-border) bg-(--vc-primary-soft) text-primary",
  teal: "border-signal-teal/30 bg-signal-teal/12 text-signal-teal",
  lavender: "border-lavender/30 bg-lavender/12 text-lavender",
};

/** Status chip: a small tinted pill. */
export function Badge({
  tone = "neutral",
  dot = false,
  pulse = false,
  className,
  children,
}: {
  tone?: Tone;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-sm border px-1.5 py-[2px] text-[10.5px] font-medium leading-none whitespace-nowrap",
        TONES[tone],
        className,
      )}
    >
      {dot && <span className={cn("size-1.5 shrink-0 rounded-full bg-current", pulse && "vc-pulse-led")} />}
      {children}
    </span>
  );
}

/** Coloured dot used alongside text for connection / engine state. */
export function StatusDot({ tone = "neutral" }: { tone?: "neutral" | "good" | "warn" | "bad" | "busy" }) {
  const fills = {
    neutral: "bg-muted-foreground",
    good: "bg-pulse-green",
    warn: "bg-warning",
    bad: "bg-coral-red",
    busy: "bg-signal-teal vc-pulse-led",
  } as const;
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", fills[tone])} />;
}

/** Inline message — advisory (info), caution (warn), failure (bad), or a local-first assurance. */
export function Notice({
  tone = "info",
  title,
  action,
  className,
  children,
}: {
  tone?: "info" | "warn" | "bad" | "good" | "privacy";
  title?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const { icon: Icon, box, ink } = {
    info: { icon: Info, box: "border-border bg-secondary/60", ink: "text-muted-foreground" },
    warn: {
      icon: AlertTriangle,
      box: "border-warning/32 bg-warning/10",
      ink: "text-warning",
    },
    bad: {
      icon: XCircle,
      box: "border-coral-red/32 bg-coral-red/10",
      ink: "text-coral-red",
    },
    good: {
      icon: CheckCircle2,
      box: "border-pulse-green/32 bg-pulse-green/10",
      ink: "text-pulse-green",
    },
    privacy: {
      icon: ShieldCheck,
      box: "border-(--vc-primary-border) bg-(--vc-primary-soft)",
      ink: "text-primary",
    },
  }[tone];
  return (
    <div
      role={tone === "bad" ? "alert" : "note"}
      className={cn("flex items-start gap-2.5 rounded-md border px-3 py-2 text-xs leading-relaxed", box, className)}
    >
      <Icon className={cn("mt-0.5 size-3.5 shrink-0", ink)} aria-hidden />
      <div className="min-w-0 flex-1">
        {title && <div className="mb-0.5 font-semibold text-foreground">{title}</div>}
        <div className="text-ink-200/90">{children}</div>
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </div>
  );
}

/** The quiet waveform used by empty states — a raised studio tile. */
function EmptyWave() {
  const bars = [0.3, 0.55, 0.8, 0.45, 0.95, 0.6, 0.35, 0.7, 1, 0.5, 0.75, 0.4, 0.85, 0.55, 0.3, 0.65, 0.9, 0.45, 0.6, 0.35];
  return (
    <div className="flex h-6 items-center justify-center gap-[2px]">
      {bars.slice(0, 9).map((height, index) => (
        <span
          key={index}
          className="w-[2.5px] rounded-full bg-ink-500"
          style={{ height: `${height * 100}%` }}
        />
      ))}
    </div>
  );
}

/** Empty state: quiet centred text and a next step, never a dashed box. */
export function Empty({
  icon,
  title,
  action,
  children,
  className,
}: {
  /** A glyph for the raised tile; the app's waveform is used when omitted. */
  icon?: ReactNode;
  title?: string;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center px-6 py-12 text-center",
        className,
      )}
    >
      <div className="relative mb-4 flex size-12 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground vc-raised">
        {icon ?? <EmptyWave />}
        <span className="pointer-events-none absolute -inset-2 rounded-xl border border-dashed border-border/50" />
      </div>
      {title && <p className="vc-heading text-[13.5px] font-semibold text-foreground">{title}</p>}
      {children && (
        <p className={cn("max-w-xs text-xs leading-relaxed text-muted-foreground", title && "mt-1")}>
          {children}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
