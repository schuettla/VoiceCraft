import { useMemo } from "react";
import type { ModelView } from "../lib/engines";
import { modelState } from "../lib/engines";
import { formatBytes, formatDuration } from "../lib/format";
import { engineLabel } from "../lib/library";
import { LicenseChip, ModelPicker, type ModelOption } from "./ModelPicker";
import { Badge } from "./common";
import { useT } from "@/i18n";

/**
 * The Music / Sound FX model list: every model of every engine of the kind, with
 * what the chosen one can do (vocals, editing a clip, length, steps, license).
 */
export function AudioModelPicker({
  models,
  chosen,
  onPick,
  onOpenModels,
}: {
  /** Every model of the kind (ready or not). */
  models: ModelView[];
  /** The one the form is showing. */
  chosen: ModelView | null;
  onPick: (modelId: string) => void;
  onOpenModels: () => void;
}) {
  const options = useMemo<ModelOption[]>(() => {
    const rows = models.map((view): ModelOption => {
      return {
        id: view.model_id ?? view.name,
        title: view.model_title ?? view.label,
        group: engineLabel(view.name) ?? view.name,
        state: modelState(view),
        note: view.download_estimate_bytes
          ? formatBytes(view.download_estimate_bytes)
          : undefined,
      };
    });
    // Models that can run now come first; the order is otherwise the backend's.
    return [...rows.filter((r) => r.state === "ready"), ...rows.filter((r) => r.state !== "ready")];
  }, [models]);

  if (models.length === 0) return null;

  return (
    <ModelPicker
      options={options}
      value={chosen?.model_id ?? ""}
      onChange={onPick}
      onOpenModels={onOpenModels}
      detail={chosen && <Detail view={chosen} />}
    />
  );
}

function Detail({ view }: { view: ModelView }) {
  const t = useT();
  const summary = view.models.find((model) => model.id === view.model_id)?.summary;
  return (
    <>
      {summary && (
        <span className="order-first basis-full pb-1 text-[11.5px] leading-snug text-muted-foreground">
          {summary}
        </span>
      )}
      <LicenseChip tier={view.license_tier} name={view.license_name} />
      {view.kind === "music" && (
        <Badge>{view.lyrics ? t("audioModel.vocals") : t("audioModel.instrumental")}</Badge>
      )}
      {view.editing && <Badge>{t("audioModel.edits")}</Badge>}
      {view.max_duration_seconds != null && (
        <Badge>{t("audioModel.upTo", { length: formatDuration(view.max_duration_seconds) })}</Badge>
      )}
      {view.default_steps != null && <Badge>{t("audioModel.steps", { count: view.default_steps })}</Badge>}
    </>
  );
}
