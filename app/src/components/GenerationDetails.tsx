import type { ReactNode } from "react";
import type { Generation } from "../lib/types";
import { engineLabel } from "../lib/library";
import { formatDuration, parseWhen } from "../lib/format";
import { Notice } from "./common";
import { hasMessage, t, useT, formatDateTime, type MessageKey } from "@/i18n";

const TEXT_LABEL: Record<Generation["kind"], MessageKey> = {
  speech: "details.script",
  music: "details.stylePrompt",
  sfx: "details.description",
};

/** "output_format" → "Output format"; engine options we know are translated. */
function humanize(key: string): string {
  const known = `param.${key}`;
  if (hasMessage(known)) return t(known);
  const spaced = key.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <p className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground">
        {children}
      </p>
    </div>
  );
}

/**
 * Everything a library row leaves out: the full prompt, lyrics, the engine's
 * options (seed, steps, preset, …), timing, and any warning or error.
 */
export function GenerationDetails({
  generation: g,
  voice,
}: {
  generation: Generation;
  voice: string | null;
}) {
  const t = useT();
  const lyrics = typeof g.params?.lyrics === "string" ? g.params.lyrics.trim() : "";
  const options = Object.entries(g.params ?? {}).filter(
    ([key, value]) =>
      key !== "lyrics" &&
      key !== "enhance" &&
      (typeof value === "number" || typeof value === "boolean" || (typeof value === "string" && value !== "")),
  );

  const facts: [string, ReactNode][] = [
    [t("details.engine"), engineLabel(g.engine)],
    [t("details.voice"), voice],
    [t("details.length"), g.duration_seconds != null ? formatDuration(g.duration_seconds) : null],
    [t("details.format"), g.format ? g.format.toUpperCase() : null],
    [t("details.device"), g.device],
    [t("details.enhanced"), g.params?.enhance === true ? t("details.enhanced.yes") : null],
    [t("details.created"), formatDateTime(parseWhen(g.created_at))],
    ...options.map(([key, value]): [string, ReactNode] => [humanize(key), String(value)]),
  ].filter((fact): fact is [string, ReactNode] => fact[1] != null && fact[1] !== "");

  return (
    <div className="space-y-3 rounded-md bg-(--vc-well) p-3">
      <Block label={TEXT_LABEL[g.kind] ? t(TEXT_LABEL[g.kind]) : t("details.text")}>{g.text}</Block>
      {lyrics && <Block label={t("details.lyrics")}>{lyrics}</Block>}
      {g.error && <Notice tone="bad">{g.error}</Notice>}
      {g.warning && <Notice tone="warn">{g.warning}</Notice>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-xs sm:grid-cols-[auto_1fr_auto_1fr]">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="truncate text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
