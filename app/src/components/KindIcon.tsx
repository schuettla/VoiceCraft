import { Mic, Music, Zap } from "lucide-react";
import type { GenerationKind } from "../lib/types";
import { cn } from "@/lib/utils";
import { useT, type MessageKey } from "@/i18n";

const KINDS: Record<GenerationKind, { icon: typeof Mic; label: MessageKey }> = {
  speech: { icon: Mic, label: "kind.speech" },
  music: { icon: Music, label: "kind.music" },
  sfx: { icon: Zap, label: "kind.sfx" },
};

/** The kind of a generation as a small icon, with the name as its tooltip text. */
export function KindIcon({ kind, className }: { kind: GenerationKind; className?: string }) {
  const t = useT();
  const { icon: Icon, label: key } = KINDS[kind] ?? KINDS.speech;
  const label = t(key);
  return (
    <Icon
      aria-label={label}
      role="img"
      className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
    >
      <title>{label}</title>
    </Icon>
  );
}
