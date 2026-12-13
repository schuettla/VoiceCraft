import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Resources } from "@/lib/types";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/Toaster";
import { Trash2 } from "lucide-react";

const POLL_MS = 3000;

/** Live machine load as compact readouts for the status bar: RAM, CPU, GPU. */
export function SystemResources() {
  const t = useT();
  const [data, setData] = useState<Resources | null>(null);
  const toast = useToast();

  async function freeVram() {
    try {
      await api.unloadModels();
      toast(t("settings.unloaded"), "success");
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  useEffect(() => {
    let alive = true;
    const tick = () =>
      api
        .resources()
        .then((next) => alive && setData(next))
        .catch(() => alive && setData(null));
    void tick();
    const timer = window.setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  if (!data) return null;

  const ramPct = pct(data.ram_used_bytes, data.ram_total_bytes);
  const gpuPct = pct(data.gpu_mem_used_bytes, data.gpu_mem_total_bytes);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-5 shrink-0 items-center gap-4 rounded-[5px] px-2 transition-colors hover:bg-accent data-[state=open]:bg-accent data-[state=open]:text-card-foreground"
        >
          {data.ram_total_bytes != null && (
            <Readout
              label="RAM"
              value={ramPct}
              text={`${formatBytes(data.ram_used_bytes)} / ${formatBytes(data.ram_total_bytes)}`}
            />
          )}
          {data.cpu_percent != null && (
            <Readout
              label="CPU"
              value={data.cpu_percent}
              text={`${Math.round(data.cpu_percent)}%`}
            />
          )}
          {data.gpu_backend ? (
            <Readout
              label="GPU"
              value={data.gpu_mem_total_bytes ? gpuPct : null}
              text={
                data.gpu_mem_total_bytes
                  ? `${formatBytes(data.gpu_mem_used_bytes)} / ${formatBytes(data.gpu_mem_total_bytes)}`
                  : data.gpu_backend
              }
            />
          ) : (
            <span className="text-muted-foreground">
              GPU —
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={6} className="w-[340px] max-w-[calc(100vw-24px)] p-0 text-xs">
        <div className="border-b px-3 py-2.5 font-medium text-foreground">{t("sys.title")}</div>
        <dl className="space-y-2.5 p-3">
          <Detail
            label={t("sys.memory")}
            value={ramPct}
            lines={[
              data.ram_total_bytes != null
                ? t("sys.memoryUsed", { used: formatBytes(data.ram_used_bytes), total: formatBytes(data.ram_total_bytes) })
                : t("common.unknown"),
            ]}
          />
          <Detail
            label="CPU"
            value={data.cpu_percent}
            lines={[
              data.cpu_vendor ?? t("sys.processor"),
              data.cpu_cores ? t("sys.cores", { count: data.cpu_cores }) : null,
            ]}
          />
          <Detail
            label="GPU"
            value={data.gpu_mem_total_bytes ? gpuPct : null}
            lines={
              data.gpu_backend
                ? [
                    data.gpu_name ?? t("sys.graphicsCard"),
                    data.gpu_mem_total_bytes
                      ? t("sys.vramUsed", { used: formatBytes(data.gpu_mem_used_bytes), total: formatBytes(data.gpu_mem_total_bytes) })
                      : null,
                    t("sys.compute", { backend: data.gpu_backend }),
                  ]
                : [t("sys.noGpu")]
            }
          />
        </dl>
        <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
          <span className="text-[10.5px] text-muted-foreground">
            {t("sys.updated", { seconds: POLL_MS / 1000 })}
          </span>
          <Button size="xs" variant="outline" onClick={() => void freeVram()}>
            <Trash2 />
            {t("settings.freeVram")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function pct(used: number | null | undefined, total: number | null | undefined): number | null {
  return used != null && total ? Math.min(100, (used / total) * 100) : null;
}

function meterColor(value: number): string {
  if (value > 85) return "bg-coral-red";
  return value > 68 ? "bg-warning" : "bg-pulse-green";
}

/** `LABEL  ▬▬▬▭▭  text` — a tiny meter with its number, one status-bar cell. */
function Readout({
  label,
  value,
  text,
}: {
  label: string;
  value: number | null;
  text: string;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="label-micro">{label}</span>
      {value != null && (
        <span className="h-1.5 w-11 overflow-hidden rounded-full bg-ink-800">
          <span
            className={cn(
              "block h-full rounded-full transition-[width] duration-300",
              meterColor(value),
            )}
            style={{ width: `${value}%` }}
          />
        </span>
      )}
      <span className="vc-mono text-[10.5px] text-ink-300">{text}</span>
    </div>
  );
}

/** One resource in the details panel: name, percentage with a bar, then facts. */
function Detail({
  label,
  value,
  lines,
}: {
  label: string;
  value: number | null;
  lines: (string | null)[];
}) {
  return (
    <div className="vc-well space-y-1.5 rounded-md p-2.5">
      <div className="flex items-baseline justify-between">
        <dt className="font-medium text-foreground">{label}</dt>
        <span className="tabular-nums text-foreground">
          {value != null ? `${Math.round(value)}%` : "—"}
        </span>
      </div>
      {value != null && (
        <div className="h-1.5 overflow-hidden rounded-full bg-ink-800">
          <div
            className={cn(
              "h-full rounded-full",
              meterColor(value),
            )}
            style={{ width: `${value}%` }}
          />
        </div>
      )}
      {lines.filter(Boolean).map((line) => (
        <dd key={line} className="text-xs text-muted-foreground">
          {line}
        </dd>
      ))}
    </div>
  );
}
