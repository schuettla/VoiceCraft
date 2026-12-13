import type { ItemStatus, StatusFilter } from "../lib/library";
import { StatusDot } from "./common";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useT, type MessageKey } from "@/i18n";

/** How many items are in each state, for whatever the Library is showing. */
export type StatusCounts = Record<ItemStatus, number> & { all: number };

const CHIPS: {
  value: StatusFilter;
  label: MessageKey;
  tone: "neutral" | "good" | "busy" | "bad";
}[] = [
  { value: "all", label: "status.all", tone: "neutral" },
  { value: "ready", label: "status.ready", tone: "good" },
  { value: "active", label: "status.generating", tone: "busy" },
  { value: "failed", label: "status.failed", tone: "bad" },
];

/**
 * Where things stand — secondary to *what* they are, so it is a quiet strip of
 * small chips under the type tabs rather than a filter of its own weight.
 *
 * It only appears when there is something to say — a job running or failed, or
 * a status already being filtered on.
 */
export function LibraryStatus({
  counts,
  value,
  onChange,
  onClearFailed,
}: {
  counts: StatusCounts;
  value: StatusFilter;
  onChange: (next: StatusFilter) => void;
  /** Delete every failed item in view. */
  onClearFailed: () => void;
}) {
  const t = useT();
  // Everything is simply ready: "All 8 · Ready 8" would say the same thing twice.
  if (value === "all" && counts.active === 0 && counts.failed === 0) return null;

  return (
    <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-background px-4">
      <div role="group" aria-label={t("status.filterLabel")} className="flex items-center gap-1">
        {CHIPS.filter(
          (chip) =>
            chip.value === "all" ||
            chip.value === "ready" ||
            counts[chip.value] > 0 ||
            chip.value === value,
        ).map((chip) => {
          const on = value === chip.value;
          return (
            <button
              key={chip.value}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(chip.value)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 text-[11px] font-medium transition-colors",
                on
                  ? "border-border bg-secondary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {chip.value !== "all" && <StatusDot tone={chip.tone} />}
              {t(chip.label)}
              <span className="font-mono tabular-nums text-muted-foreground/80">{counts[chip.value]}</span>
            </button>
          );
        })}
      </div>

      {counts.failed > 0 && (
        <Button
          size="xs"
          variant="ghost"
          className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-coral-red"
          onClick={onClearFailed}
        >
          {t("status.clearFailed", { count: counts.failed })}
        </Button>
      )}
    </div>
  );
}
