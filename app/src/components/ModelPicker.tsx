import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, ChevronDown } from "lucide-react";
import { modelStateText, type ModelState } from "../lib/engines";
import type { LicenseTier } from "../lib/types";
import { Badge, Field, StatusDot } from "./common";
import { useT, type MessageKey } from "@/i18n";
import { cn } from "@/lib/utils";

/** One entry of the list: a checkpoint, and whether it can run right now. */
export interface ModelOption {
  /** The catalog id. */
  id: string;
  title: string;
  /** The engine it belongs to; options are grouped by it when there are several. */
  group: string;
  state: ModelState;
  /** Overrides the standard note for the state ("not downloaded · 10.1 GB"). */
  note?: string;
}

const DOT: Record<ModelState, "good" | "warn" | "bad"> = {
  ready: "good",
  download: "warn",
  install: "warn",
  unsupported: "bad",
};

const DOT_FILL: Record<ModelState, string> = {
  ready: "bg-pulse-green",
  download: "bg-warning",
  install: "bg-warning",
  unsupported: "bg-coral-red",
};

/**
 * The model chooser every Generate mode shares, as one card that says what the
 * chosen model is: its state, its size, a line of summary and its licence. The
 * full list opens over it. Models that aren't ready can still be picked — the
 * form below then says what to install or download, and the Models page is one
 * click away.
 */
export function ModelPicker({
  options,
  value,
  onChange,
  onOpenModels,
  label,
  detail,
  disabled,
}: {
  options: ModelOption[];
  value: string;
  onChange: (id: string) => void;
  onOpenModels: () => void;
  label?: string;
  /** What the chosen model is and can do: chips and a summary line in the card. */
  detail?: ReactNode;
  disabled?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.id === value) ?? options[0];

  useEffect(() => {
    function onDown(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, []);

  if (!selected) return null;
  const note = selected.note ?? modelStateText(selected.state);

  return (
    <Field
      label={label ?? t("picker.model")}
      right={
        <button
          type="button"
          onClick={onOpenModels}
          className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground transition-colors hover:text-primary"
        >
          {t("picker.manage")}
          <ArrowUpRight className="size-3" />
        </button>
      }
    >
      <div
        ref={ref}
        className="relative"
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          disabled={disabled}
          className="w-full rounded-md border border-input bg-(--vc-well) px-3 py-2 text-left transition-colors hover:border-ink-500 disabled:opacity-50"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <StatusDot tone={DOT[selected.state]} />
              <span className="truncate text-[13px] font-semibold text-foreground">
                {selected.title}
              </span>
              {note && (
                <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{note}</span>
              )}
            </div>
            <ChevronDown
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-180",
              )}
            />
          </div>
          {detail && <div className="mt-2 flex flex-wrap items-center gap-1">{detail}</div>}
        </button>

        {open && (
          <div className="vc-popover absolute inset-x-0 top-[calc(100%+4px)] z-30 max-h-72 overflow-y-auto rounded-md">
            {options.map((option) => {
              const isSelected = option.id === selected.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => {
                    onChange(option.id);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-start gap-2.5 border-b border-border/50 px-3 py-2 text-left transition-colors last:border-b-0",
                    isSelected ? "bg-(--vc-primary-soft)" : "hover:bg-accent",
                  )}
                >
                  <span
                    className={cn("mt-1.5 size-2 shrink-0 rounded-full", DOT_FILL[option.state])}
                    title={modelStateText(option.state)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12.5px] font-medium text-foreground">
                        {option.title}
                      </span>
                      {option.note && (
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {option.note}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                      {modelStateText(option.state)} · {option.group}
                    </div>
                  </div>
                  {isSelected && <Check className="mt-1 size-3.5 shrink-0 text-primary" />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Field>
  );
}

const TIER_TEXT: Record<LicenseTier, MessageKey | null> = {
  open: null,
  conditional: "license.conditional",
  noncommercial: "license.noncommercial",
};

const TIER_PREFIX: Record<LicenseTier, string> = {
  open: "OPEN",
  conditional: "TERMS",
  noncommercial: "NC",
};

const TIER_TONE: Record<LicenseTier, "good" | "warn" | "bad"> = {
  open: "good",
  conditional: "warn",
  noncommercial: "bad",
};

/**
 * The licence, as one chip: a tier prefix (OPEN / TERMS / NC) in mono, then the
 * licence's own name. Open stays quiet, the other two speak up.
 */
export function LicenseChip({ tier, name }: { tier: LicenseTier; name: string | null }) {
  const t = useT();
  const fallback = TIER_TEXT[tier] ? t(TIER_TEXT[tier]) : null;
  if (!fallback && !name) return null;
  return (
    <Badge tone={TIER_TONE[tier]} className="gap-1 font-mono text-[10px]">
      <span className="opacity-75">{TIER_PREFIX[tier]}</span>
      <span className="opacity-40">·</span>
      <span className="font-sans font-medium">{name ?? fallback}</span>
    </Badge>
  );
}
