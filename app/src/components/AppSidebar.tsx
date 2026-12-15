import { useEffect, useState } from "react";
import {
  AudioLines,
  AudioWaveform,
  Boxes,
  Captions,
  Library,
  Settings,
  UserRound,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { api } from "@/lib/api";
import { isTauri } from "@/lib/tauri";
import { useT } from "@/i18n";
import { TOOLBAR_H } from "@/components/common";
import { cn } from "@/lib/utils";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";

export type View =
  | "profiles"
  | "generate"
  | "transcribe"
  | "library"
  | "edit"
  | "models"
  | "settings";

type NavItem = { id: View; icon: LucideIcon };

export const NAV_GROUPS: { id: "create" | "audio" | "system"; items: NavItem[] }[] = [
  {
    id: "create",
    items: [
      { id: "generate", icon: AudioLines },
      { id: "profiles", icon: UserRound },
      { id: "transcribe", icon: Captions },
    ],
  },
  {
    id: "audio",
    items: [
      { id: "library", icon: Library },
      { id: "edit", icon: AudioWaveform },
    ],
  },
  {
    id: "system",
    items: [
      { id: "models", icon: Boxes },
      { id: "settings", icon: Settings },
    ],
  },
];

const POLL_MS = 5000;

/** Running jobs and model downloads, for the badges in the nav. */
function useActivity(): { jobs: number; downloads: number; transcripts: number } {
  const [activity, setActivity] = useState({ jobs: 0, downloads: 0, transcripts: 0 });
  useEffect(() => {
    let alive = true;
    const tick = () =>
      Promise.all([api.listGenerations(20), api.listModels(), api.listTranscripts()])
        .then(([generations, { models }, list]) => {
          if (!alive) return;
          const jobs = generations.filter((g) => g.status === "queued" || g.status === "processing").length;
          const downloads = models.filter(
            (m) => m.job?.state === "queued" || m.job?.state === "downloading",
          ).length;
          const transcripts = list.filter((x) => x.status === "queued" || x.status === "processing").length;
          setActivity((current) =>
            current.jobs === jobs && current.downloads === downloads && current.transcripts === transcripts
              ? current
              : { jobs, downloads, transcripts },
          );
        })
        .catch(() => undefined); // the status bar already reports an unreachable backend
    void tick();
    const timer = window.setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);
  return activity;
}

/** The app's mark: an outlined console tile with signal bars (v2). */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" fill="none" className={cn("size-6 shrink-0", className)} aria-hidden="true">
      <rect
        x="1"
        y="1"
        width="26"
        height="26"
        rx="6"
        fill="var(--primary)"
        fillOpacity="0.14"
        stroke="var(--primary)"
        strokeOpacity="0.5"
      />
      <rect x="6.5" y="11" width="2.2" height="6" rx="1.1" fill="var(--primary)" />
      <rect x="10.4" y="7.5" width="2.2" height="13" rx="1.1" fill="var(--primary)" />
      <rect x="14.3" y="5.5" width="2.2" height="17" rx="1.1" fill="var(--foreground)" />
      <rect x="18.2" y="9" width="2.2" height="10" rx="1.1" fill="var(--primary)" />
    </svg>
  );
}

const ITEM =
  "relative h-8 rounded-md text-[13px] font-medium text-sidebar-foreground [&_svg]:text-ink-400 data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground data-[active=true]:before:absolute data-[active=true]:before:inset-y-1.5 data-[active=true]:before:left-0 data-[active=true]:before:w-[2.5px] data-[active=true]:before:rounded-r-full data-[active=true]:before:bg-sidebar-primary data-[active=true]:[&_svg]:text-sidebar-primary";

export function AppSidebar({
  view,
  onNavigate,
  onRunSetup,
}: {
  view: View;
  onNavigate: (view: View) => void;
  onRunSetup: () => void;
}) {
  const t = useT();
  const { jobs, downloads, transcripts } = useActivity();
  const badges: Partial<Record<View, { text: string; className: string }>> = {
    generate: jobs ? { text: String(jobs), className: "border-(--vc-primary-border) bg-(--vc-primary-soft) !text-primary" } : undefined,
    transcribe: transcripts ? { text: String(transcripts), className: "border-(--vc-primary-border) bg-(--vc-primary-soft) !text-primary" } : undefined,
    models: downloads ? { text: `${downloads}↓`, className: "bg-signal-teal/12 !text-signal-teal" } : undefined,
  };
  // The status bar runs under the sidebar, so the fixed sidebar column ends above it.
  return (
    <Sidebar
      collapsible="icon"
      className="bottom-auto h-[calc(100svh_-_var(--status-bar-h))]"
    >
      <SidebarHeader
        data-tauri-drag-region
        className={cn(
          "flex-row items-center justify-between border-b border-sidebar-border px-3 py-0",
          TOOLBAR_H,
          "group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0",
        )}
      >
        <span className="pointer-events-none flex min-w-0 items-center gap-2 group-data-[collapsible=icon]:hidden">
          <BrandMark className="size-6" />
          <span className="truncate text-[13.5px] font-semibold tracking-tight text-foreground">
            VoiceCraft
          </span>
        </span>
        <SidebarTrigger className="text-muted-foreground" />
      </SidebarHeader>

      <SidebarContent>
        {NAV_GROUPS.map((group) => (
          <SidebarGroup key={group.id} className="py-1.5">
            <SidebarGroupLabel className="vc-micro text-muted-foreground/75">
              {t(`nav.group.${group.id}`)}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu className="gap-0.5">
                {group.items.map((item) => (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      isActive={view === item.id}
                      tooltip={t(`nav.${item.id}.hint`)}
                      onClick={() => onNavigate(item.id)}
                      className={ITEM}
                    >
                      <item.icon />
                      <span>{t(`nav.${item.id}`)}</span>
                    </SidebarMenuButton>
                    {badges[item.id] && (
                      <SidebarMenuBadge className={cn("vc-mono top-2! rounded-sm border text-[10px]", badges[item.id]!.className)}>
                        {badges[item.id]!.text}
                      </SidebarMenuBadge>
                    )}
                  </SidebarMenuItem>
                ))}
                {/* Re-running setup is a system task, so it lives with Models and Settings. */}
                {group.id === "system" && isTauri() && (
                  <SidebarMenuItem>
                    <SidebarMenuButton tooltip={t("nav.setup.tooltip")} onClick={onRunSetup} className={ITEM}>
                      <Wrench />
                      <span>{t("nav.setup")}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarRail />
    </Sidebar>
  );
}
