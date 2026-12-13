import { useState } from "react";
import type { LoudnessReport } from "../../lib/types";
import { Field, OptionSelect } from "../../components/common";
import { Button } from "@/components/ui/button";
import { Dialog } from "../../components/Dialog";
import { api } from "../../lib/api";
import { useToast } from "../../components/Toaster";
import { useMedia } from "../MediaContext";
import { useEditor } from "../store";
import { formatNumber, useT } from "@/i18n";

/** Measures any source in the media bin against the project's master loudness
 * target — the analyze/loudness endpoint already existed but had no UI. */
export function LoudnessDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const editor = useEditor();
  const media = useMedia();
  const toast = useToast();
  const target = editor.state.data.master.loudness.target_lufs;
  const [key, setKey] = useState(media.clips[0]?.key ?? "");
  const [report, setReport] = useState<LoudnessReport | null>(null);
  const [busy, setBusy] = useState(false);

  async function measure() {
    const clip = media.byKey.get(key);
    if (!clip) return;
    setBusy(true);
    setReport(null);
    try {
      setReport(await api.analyzeLoudness(clip.ref));
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  const withinTarget = report?.integrated_lufs != null && Math.abs(report.integrated_lufs - target) <= 1;

  return (
    <Dialog onClose={onClose} title={t("loudness.title")} footer={<Button variant="outline" onClick={onClose}>{t("common.close")}</Button>}>
      <div className="space-y-3">
        <Field label={t("loudness.source")}>
          <OptionSelect
            value={key}
            placeholder={t("loudness.nothing")}
            onChange={(value) => {
              setKey(value);
              setReport(null);
            }}
            options={media.clips.map((c) => ({ value: c.key, label: c.title }))}
          />
        </Field>
        <Button size="sm" variant="outline" onClick={measure} disabled={!key || busy}>
          {busy ? t("loudness.measuring") : t("loudness.measure")}
        </Button>
        {report && (
          <div className="space-y-1.5 border-t pt-3 text-[13px]">
            <Row label={t("loudness.integrated")} value={report.integrated_lufs} unit=" LUFS" />
            <Row label={t("loudness.truePeak")} value={report.true_peak_db} unit=" dBTP" />
            <Row label={t("loudness.range")} value={report.loudness_range} unit=" LU" />
            <p className={withinTarget ? "mt-1 text-pulse-green" : "mt-1 text-warning"}>
              {withinTarget ? t("loudness.within", { target }) : t("loudness.off", { target })}
            </p>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function Row({ label, value, unit }: { label: string; value: number | null; unit: string }) {
  return (
    <div className="flex justify-between text-foreground">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono">{value != null ? `${formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}${unit}` : "—"}</span>
    </div>
  );
}
