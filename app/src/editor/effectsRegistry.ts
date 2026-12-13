import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { EffectSpec } from "../lib/types";
import { hasMessage, t } from "@/i18n";

/* The effects catalog rarely changes within a session (it's fixed by the
 * local ffmpeg build), so fetch it once and share it — same pattern as
 * lib/preferences.ts. */

let cache: EffectSpec[] | null = null;
let inFlight: Promise<EffectSpec[]> | null = null;

function load(): Promise<EffectSpec[]> {
  if (cache) return Promise.resolve(cache);
  inFlight ??= api
    .listEffects()
    .then((specs) => {
      cache = specs;
      return specs;
    })
    .catch(() => [])
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/* The catalog comes from the backend in English. Known effects, categories and
 * parameters are translated by key; anything new falls back to the backend text,
 * so adding an effect on the backend never breaks the UI. */

const slug = (text: string) =>
  text.toLowerCase().replace(/&/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

export function effectLabel(spec: Pick<EffectSpec, "type" | "label">): string {
  const key = `fx.type.${spec.type}`;
  return hasMessage(key) ? t(key) : spec.label;
}

export function categoryLabel(category: string): string {
  const key = `fx.cat.${slug(category)}`;
  return hasMessage(key) ? t(key) : category;
}

export function paramLabel(label: string): string {
  const key = `fx.p.${slug(label)}`;
  return hasMessage(key) ? t(key) : label;
}

export function useEffectsRegistry(): EffectSpec[] {
  const [specs, setSpecs] = useState<EffectSpec[]>(cache ?? []);
  useEffect(() => {
    void load().then(setSpecs);
  }, []);
  return specs;
}
