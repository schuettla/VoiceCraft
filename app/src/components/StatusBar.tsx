import { ShieldCheck } from "lucide-react";
import type { Health } from "@/lib/types";
import { EngineStatus } from "@/components/EngineStatus";
import { SystemResources } from "@/components/SystemResources";
import { RecordingIndicator } from "@/components/transcribe/RecordingControls";
import { useT } from "@/i18n";

/** The window's status bar, full width under the sidebar and content: backend /
 * engine state on the left, where the app runs and machine load on the right.
 * Items open details panels on click. Fixed-height and always visible, like a desktop app's. */
export function StatusBar({
  health,
  reachable,
  onOpenModels,
  onRunSetup,
  onOpenTranscript,
}: {
  health: Health | null;
  reachable: boolean | null;
  onOpenModels: () => void;
  onRunSetup: () => void;
  onOpenTranscript: (id: string) => void;
}) {
  const t = useT();
  return (
    <footer data-slot="statusbar" className="flex h-(--status-bar-h) shrink-0 items-center gap-4 border-t border-border bg-ink-950 px-3 text-[11px] text-ink-300">
      <span
        title={`${t("shell.onDevice")} — 127.0.0.1:17610`}
        className="flex h-5 shrink-0 items-center gap-1.5 font-medium text-pulse-green max-sm:hidden"
      >
        <ShieldCheck className="size-3.5 shrink-0" />
        <span className="truncate">{t("shell.localOnly")}</span>
      </span>
      <RecordingIndicator onOpen={onOpenTranscript} />
      <EngineStatus
        health={health}
        reachable={reachable}
        onOpenModels={onOpenModels}
        onRunSetup={onRunSetup}
      />
      <div className="ml-auto flex min-w-0 shrink-0 items-center gap-4">
        <span className="vc-mono truncate text-[10.5px] text-ink-500 max-md:hidden">127.0.0.1:17610</span>
        <SystemResources />
      </div>
    </footer>
  );
}
