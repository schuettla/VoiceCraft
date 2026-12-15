import { useState } from "react";
import type { EngineStatus as Engine, Health } from "@/lib/types";
import { isTauri } from "@/lib/tauri";
import { StatusDot } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t, useT } from "@/i18n";

/** Display names for the backend's engine ids (the health payload carries ids only). */
const ENGINE_LABEL: Record<string, string> = {
  qwen: "Qwen3-TTS",
  kokoro: "Kokoro",
  kitten: "KittenTTS 2",
  acestep: "ACE-Step",
  moss_sfx: "MOSS-SoundEffect",
  sa3_music: "Stable Audio 3 (music)",
  sa3_sfx: "Stable Audio 3 (effects)",
  whisper: "Whisper",
  parakeet: "Parakeet",
};

const label = (name: string) => ENGINE_LABEL[name] ?? name;

type Tone = "good" | "warn" | "bad" | "busy";
type Fix = "models" | "setup";

/** Something the user should know about, with what it means and how to fix it. */
type Issue = { tone: Tone; text: string; detail: string; fix?: Fix };

/** FR13: say what the backend is doing rather than showing a blind spinner. */
function issues(health: Health | null, reachable: boolean | null): Issue[] {
  if (reachable === null) {
    return [{ tone: "busy", text: t("engine.connecting"), detail: t("engine.connecting.detail") }];
  }
  if (!reachable) {
    return [
      {
        tone: "bad",
        text: t("engine.offline"),
        detail: t("engine.offline.detail"),
        fix: "setup",
      },
    ];
  }
  if (!health) return [];

  const list: Issue[] = [];
  if (!health.ffmpeg) {
    list.push({
      tone: "bad",
      text: t("engine.noFfmpeg"),
      detail: t("engine.noFfmpeg.detail"),
    });
  }
  for (const engine of health.engines) {
    // Engines the user installs on demand (music, SFX) aren't a fault when absent.
    if (engine.optional && !engine.available) continue;
    if (!engine.available) {
      list.push({
        tone: "warn",
        text: t("engine.notInstalled", { name: label(engine.name) }),
        detail: t("engine.notInstalled.detail"),
        fix: "setup",
      });
    } else if (!engine.model_downloaded) {
      // Installed but no weights on disk: the first generation would stall on
      // a multi-gigabyte download. Say so here rather than letting it surprise them.
      list.push({
        tone: "warn",
        text: t("engine.noModel", { name: label(engine.name) }),
        detail: t("engine.noModel.detail", { model: engine.model ?? t("engine.itsModel") }),
        fix: "models",
      });
    }
  }
  return list;
}

/** One engine's state in a few words, for the details panel. */
function engineState(engine: Engine): { tone: Tone | "neutral"; text: string } {
  if (!engine.available) {
    return engine.optional
      ? { tone: "neutral", text: t("engine.state.notInstalledOptional") }
      : { tone: "warn", text: t("common.notInstalled") };
  }
  if (!engine.model_downloaded) return { tone: "warn", text: t("engine.state.notDownloaded") };
  if (engine.loaded) return { tone: "good", text: `${t("engine.state.loaded")}${engine.device ? ` · ${engine.device}` : ""}` };
  return { tone: "neutral", text: t("engine.state.ready") };
}

/**
 * Engine / backend state at the left of the status bar. One summary item; a
 * click opens a panel with every issue (and how to fix it) and each engine.
 */
export function EngineStatus({
  health,
  reachable,
  onOpenModels,
  onRunSetup,
}: {
  health: Health | null;
  reachable: boolean | null;
  onOpenModels: () => void;
  onRunSetup: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const found = issues(health, reachable);
  const loaded = health && reachable ? health.engines.filter((engine) => engine.loaded) : [];

  const summary: { tone: Tone; text: string } =
    found.length > 1
      ? {
          tone: found.some((issue) => issue.tone === "bad") ? "bad" : "warn",
          text: t("engine.summary.issues", { count: found.length }),
        }
      : found[0] ?? { tone: "good", text: t("engine.summary.ready") };

  function fix(kind: Fix) {
    setOpen(false);
    if (kind === "models") onOpenModels();
    else onRunSetup();
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-5 min-w-0 items-center gap-x-4 overflow-hidden rounded-[5px] px-2 font-medium transition-colors hover:bg-accent hover:text-card-foreground data-[state=open]:bg-accent data-[state=open]:text-card-foreground"
        >
          <span className="flex shrink-0 items-center gap-1.5">
            <StatusDot tone={summary.tone} />
            {summary.text}
          </span>
          {loaded.map((engine) => (
            <span key={engine.name} className="flex shrink-0 items-center gap-1.5">
              <StatusDot tone="good" />
              {t("engine.loadedLine", { name: label(engine.name) })}{engine.device ? ` · ${engine.device}` : ""}
            </span>
          ))}
        </button>
      </PopoverTrigger>

      <PopoverContent side="top" align="start" sideOffset={6} className="w-[410px] max-w-[calc(100vw-24px)] p-0 text-xs">
        <div className="flex items-baseline justify-between gap-3 border-b px-3 py-2.5">
          <span className="font-medium text-foreground">{t("engine.panel.title")}</span>
          <span className="text-xs text-muted-foreground">
            {reachable
              ? health
                ? t("engine.panel.connectedVersion", { version: health.version })
                : t("engine.panel.connected")
              : reachable === null
                ? t("engine.panel.connectingShort")
                : t("engine.panel.offlineShort")}
          </span>
        </div>

        {found.length > 0 ? (
          <ul className="space-y-2 p-3">
            {found.map((issue) => (
              <li key={issue.text} className="vc-well space-y-1.5 rounded-md p-2.5">
                <div className="flex items-center gap-2 font-medium text-foreground">
                  <StatusDot tone={issue.tone} />
                  {issue.text}
                </div>
                <p className="pl-3.5 text-xs leading-relaxed text-muted-foreground">{issue.detail}</p>
                {issue.fix === "models" && (
                  <div className="pl-3.5">
                    <Button size="xs" variant="outline" onClick={() => fix("models")}>
                      {t("engine.panel.openModels")}
                    </Button>
                  </div>
                )}
                {issue.fix === "setup" && isTauri() && (
                  <div className="pl-3.5">
                    <Button size="xs" variant="outline" onClick={() => fix("setup")}>
                      {t("engine.panel.runSetup")}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-3 py-2.5 text-xs text-muted-foreground">{t("engine.panel.allGood")}</p>
        )}

        {health && reachable && health.engines.length > 0 && (
          <div className="border-t px-3 py-2.5">
            <div className="mb-1.5 text-[10.5px] font-semibold tracking-wider text-ink-500 uppercase">
              {t("engine.panel.engines")}
            </div>
            <ul className="vc-well divide-y rounded-md">
              {health.engines.map((engine) => {
                const state = engineState(engine);
                return (
                  <li key={engine.name} className="flex items-center gap-2 px-2.5 py-1.5 text-[11.5px]">
                    <StatusDot tone={state.tone} />
                    <span className="min-w-0 flex-1 truncate text-foreground" title={engine.model ?? undefined}>
                      {label(engine.name)}
                    </span>
                    <span className="shrink-0 text-muted-foreground">{state.text}</span>
                  </li>
                );
              })}
            </ul>
            <div className="mt-1.5 truncate text-[11px] text-muted-foreground" title={health.data_dir}>
              {t("engine.panel.data")} <span className="font-mono">{health.data_dir}</span>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
