import type { ReactNode } from "react";
import type { AudioEngine } from "../lib/types";
import { formatBytes } from "../lib/format";
import { HfTokenField } from "./HfTokenField";
import { Notice } from "./common";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";

/** What the card reads of an engine (music, sound effects or transcription). */
type GateEngine = Pick<
  AudioEngine,
  | "label"
  | "installed"
  | "supported"
  | "unsupported_reason"
  | "model_downloaded"
  | "model_title"
  | "download_estimate_bytes"
  | "license_name"
  | "gated"
>;

/**
 * Between a mode's tab and its form: until the engine is installed, supported
 * and has its weights, show one card that says what is missing and where to get
 * it, instead of a form whose Generate button can only fail. `children` renders
 * once the engine is ready.
 *
 * `engine` is the default engine of the mode's kind as `/api/audio-engines`
 * reports it (null while that call is in flight or when the backend doesn't know
 * of one).
 */
export function EngineGate<E extends GateEngine>({
  engine,
  passedOver = null,
  loading,
  subject,
  noun,
  plural = false,
  lead = null,
  onOpenModels,
  children,
}: {
  engine: E | null;
  /**
   * The kind's usual engine, when this machine can't run it and `engine` is the
   * lighter one offered instead (ACE-Step on a PC without an NVIDIA GPU).
   */
  passedOver?: GateEngine | null;
  loading: boolean;
  /** The Models page section and the card titles: "Sound effects", "Music generation". */
  subject: string;
  /** Lower-case, for running text: "sound-effect", "music". */
  noun: string;
  /** "Sound effects aren't installed", but "Music generation isn't". */
  plural?: boolean;
  /** Why this engine is the one on offer, shown above whatever card is needed. */
  lead?: ReactNode;
  onOpenModels: () => void;
  children: (engine: E) => ReactNode;
}) {
  const t = useT();
  if (loading && !engine) {
    return <p className="py-8 text-sm text-muted-foreground">{t("gate.checking", { noun })}</p>;
  }
  if (!engine) {
    return (
      <Notice tone="bad">
        {t("gate.noSupport", { noun })}
      </Notice>
    );
  }
  const size = engine.download_estimate_bytes
    ? ` (${formatBytes(engine.download_estimate_bytes)})`
    : "";
  if (!engine.supported) {
    return (
      <>
        {lead && <Notice tone="info" className="mb-3">{lead}</Notice>}
        <EngineCard engine={engine} title={t("gate.cantRun", { subject })}>
          <p>{engine.unsupported_reason}</p>
        </EngineCard>
      </>
    );
  }
  // A gated model needs the user's Hugging Face token before it can download, so
  // the card carries the field instead of sending them to find it.
  const needsToken = engine.gated && !engine.model_downloaded;
  if (!engine.installed) {
    return (
      <>
      {lead && <Notice tone="info" className="mb-3">{lead}</Notice>}
      <EngineCard
        engine={engine}
        passedOver={passedOver}
        title={t(plural ? "gate.notInstalled.plural" : "gate.notInstalled.singular", { subject })}
        action={
          <Button type="button" onClick={onOpenModels}>
            {t("gate.installEngine")}
          </Button>
        }
      >
        <p>{t("gate.installSteps", { size, subject })}</p>
        {needsToken && <GatedStep engine={engine} />}
      </EngineCard>
      </>
    );
  }
  if (!engine.model_downloaded) {
    return (
      <>
      {lead && <Notice tone="info" className="mb-3">{lead}</Notice>}
      <EngineCard
        engine={engine}
        passedOver={passedOver}
        title={t("gate.modelMissing", { noun })}
        action={
          <Button type="button" onClick={onOpenModels}>
            {t("gate.downloadModel")}
          </Button>
        }
      >
        <p>
          {t("gate.downloadHint", { model: engine.model_title ?? t("gate.theModel"), size, subject })}
        </p>
        {needsToken && <GatedStep engine={engine} />}
      </EngineCard>
      </>
    );
  }
  return <>{children(engine)}</>;
}

/** The gated-model part of an install card: what it is, and the token field. */
function GatedStep({ engine }: { engine: GateEngine }) {
  const t = useT();
  return (
    <div className="space-y-2 rounded-md border px-3 py-3">
      <p>
        {t("gate.gated", { model: engine.model_title ?? t("gate.thisModel") })}
      </p>
      <HfTokenField />
    </div>
  );
}

function EngineCard({
  engine,
  passedOver = null,
  title,
  children,
  action,
}: {
  engine: GateEngine;
  passedOver?: GateEngine | null;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="space-y-3 rounded-md border bg-card/40 px-4 py-4">
      <div>
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {engine.label}
          {engine.license_name ? ` · ${engine.license_name}` : ""}
        </p>
      </div>
      {passedOver && (
        <Notice tone="info">
          {t("gate.passedOver", {
            passed: passedOver.label,
            reason: passedOver.unsupported_reason ? ` (${passedOver.unsupported_reason})` : "",
            engine: engine.label,
          })}
        </Notice>
      )}
      <div className="space-y-2 text-[13px] leading-relaxed text-muted-foreground">
        {children}
      </div>
      {action}
    </div>
  );
}
