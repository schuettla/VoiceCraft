import { useCallback, useEffect, useState } from "react";
import { api } from "./lib/api";
import type { Health } from "./lib/types";
import { isTauri, setupApi } from "./lib/tauri";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { ToastProvider } from "./components/Toaster";
import { StatusBar } from "./components/StatusBar";
import { BareTitleBar, WindowControls } from "./components/WindowControls";
import { PageBarSlot, TOOLBAR_H } from "./components/common";
import { UpdateNotifier } from "./components/UpdateNotifier";
import { ConfirmProvider } from "./components/Confirm";
import { RecorderProvider } from "./components/transcribe/recorder";
import { AudioProvider, PlayerDock } from "./components/AudioPlayer";
import { AppSidebar, BrandMark, NAV_GROUPS, type View } from "./components/AppSidebar";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { useDesktopBehavior } from "@/hooks/use-desktop-behavior";
import { useDictationTrayLabels } from "./lib/dictation";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProfilesPage, type VoiceDraft } from "./pages/Profiles";
import { GeneratePage, type GenerateHandoff } from "./pages/Generate";
import { LibraryPage } from "./pages/Library";
import { TranscribePage } from "./pages/Transcribe";
import { EditPage } from "./pages/Edit";
import { ModelsPage } from "./pages/Models";
import { SettingsPage } from "./pages/Settings";
import { SetupPage } from "./pages/Setup";

/** Views that lay out their own panes and scrolling instead of one scrolling page. */
const FULL_BLEED: View[] = ["edit", "generate", "settings", "library", "transcribe"];

/** Nav order, so Ctrl+1…7 matches what the sidebar shows top to bottom. */
const VIEW_ORDER = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.id));

type Phase = "booting" | "setup" | "ready";

export default function App() {
  const t = useT();
  const [phase, setPhase] = useState<Phase>("booting");
  const [view, setView] = useState<View>("generate");
  const [health, setHealth] = useState<Health | null>(null);
  const [reachable, setReachable] = useState<boolean | null>(null);
  // Set by the Library ("edit this clip", "use this script"); Generate takes it.
  const [handoff, setHandoff] = useState<GenerateHandoff | null>(null);
  const clearHandoff = useCallback(() => setHandoff(null), []);
  const openInGenerate = useCallback((next: GenerateHandoff) => {
    setHandoff(next);
    setView("generate");
  }, []);
  // Set by Transcribe ("make a voice"); the Profiles page opens its form with it.
  const [voiceDraft, setVoiceDraft] = useState<VoiceDraft | null>(null);
  const clearVoiceDraft = useCallback(() => setVoiceDraft(null), []);
  const makeVoice = useCallback((draft: VoiceDraft) => {
    setVoiceDraft(draft);
    setView("profiles");
  }, []);
  // Which transcript is open, kept here so it survives a view switch.
  const [transcriptId, setTranscriptId] = useState<string | null>(null);
  const openTranscript = useCallback((id: string) => {
    setTranscriptId(id);
    setView("transcribe");
  }, []);

  useDesktopBehavior(VIEW_ORDER, setView);
  useDictationTrayLabels();
  // The top-row element pages portal their header into (see PageHeader).
  const [pageBar, setPageBar] = useState<HTMLElement | null>(null);

  /** Boot: wait for the backend; fall back to onboarding if it can't start. */
  const boot = useCallback(async () => {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try {
        setHealth(await api.health());
        setReachable(true);
        setPhase("ready");
        return;
      } catch {
        if (isTauri() && attempt === 1) {
          // The runtime may exist but the backend may not have been started.
          try {
            const status = await setupApi.status();
            if (!status.engines) {
              setPhase("setup");
              return;
            }
            await setupApi.startBackend();
          } catch {
            setPhase("setup");
            return;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    // Browser preview has no setup wizard — show the app and its offline badge.
    setPhase(isTauri() ? "setup" : "ready");
    setReachable(false);
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  const poll = useCallback(async () => {
    try {
      setHealth(await api.health());
      setReachable(true);
    } catch {
      setReachable(false);
    }
  }, []);

  useEffect(() => {
    if (phase !== "ready") return;
    const timer = window.setInterval(poll, 5000);
    return () => window.clearInterval(timer);
  }, [phase, poll]);

  if (phase === "booting") {
    return (
      <div className="flex h-full flex-col">
        <BareTitleBar />
        <div className="flex flex-1 flex-col items-center justify-center gap-4">
          <BrandMark className="size-14" />
          <span className="vc-heading text-lg font-semibold text-foreground">VoiceCraft</span>
          <div className="vc-indeterminate-bar h-1 w-44 rounded-full" />
          <span className="text-xs text-muted-foreground">{t("app.booting")}</span>
        </div>
      </div>
    );
  }

  if (phase === "setup") {
    return (
      <TooltipProvider>
        <ToastProvider>
          <div className="flex h-full flex-col">
            <BareTitleBar />
            <main className="min-h-0 flex-1 overflow-y-auto px-6">
              <SetupPage
                onReady={() => {
                  setPhase("ready");
                  void poll();
                }}
              />
            </main>
          </div>
        </ToastProvider>
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider delayDuration={200}>
      <ToastProvider>
        <ConfirmProvider>
        {/* Above the views, so a recording carries on while you move between them. */}
        <RecorderProvider>
        <UpdateNotifier />
        <AudioProvider>
          {/* The app column: sidebar + content on top, then the status bar, which
              runs the full window width instead of stopping at the sidebar. */}
          <div className="flex h-full min-h-0 flex-col">
            <SidebarProvider
              className="min-h-0 flex-1"
              style={{ "--sidebar-width": "14rem", "--sidebar-width-icon": "3.5rem" } as React.CSSProperties}
            >
              <AppSidebar
                view={view}
                onNavigate={setView}
                onRunSetup={() => setPhase("setup")}
              />
              <SidebarInset className="min-h-0 overflow-hidden">
                {/* The window's top row: the current page's bar (portalled in by
                    PageHeader) and, on Windows, the caption buttons. */}
                <header
                  data-tauri-drag-region
                  className={cn("flex shrink-0 items-stretch border-b border-border bg-card/80", TOOLBAR_H)}
                >
                  <div ref={setPageBar} data-tauri-drag-region className="flex min-w-0 flex-1" />
                  <WindowControls />
                </header>
                <PageBarSlot.Provider value={pageBar}>
                {/* The editor and Generate manage their own panes and scrolling;
                    every other page scrolls as one column. */}
                <main
                  className={cn(
                    "min-h-0 flex-1",
                    FULL_BLEED.includes(view) ? "overflow-hidden" : "overflow-y-auto",
                  )}
                >
                  {view === "edit" && <EditPage onOpenTranscript={openTranscript} />}
                  {view === "generate" && (
                    <GeneratePage
                      health={health}
                      onOpenModels={() => setView("models")}
                      onOpenProfiles={() => setView("profiles")}
                      onOpenTranscribe={() => setView("transcribe")}
                      handoff={handoff}
                      onHandoffUsed={clearHandoff}
                    />
                  )}
                  {view === "settings" && <SettingsPage onRunSetup={() => setPhase("setup")} />}
                  {view === "library" && (
                    <LibraryPage onOpenInGenerate={openInGenerate} onOpenTranscript={openTranscript} />
                  )}
                  {view === "transcribe" && (
                    <TranscribePage
                      selected={transcriptId}
                      onSelect={setTranscriptId}
                      onOpenModels={() => setView("models")}
                      onOpenGenerate={(text) => openInGenerate({ kind: "script", text })}
                      onOpenEditor={() => setView("edit")}
                      onMakeVoice={makeVoice}
                    />
                  )}
                  {!FULL_BLEED.includes(view) && (
                    <div className="px-6 py-5">
                      {view === "profiles" && (
                        <ProfilesPage health={health} draft={voiceDraft} onDraftUsed={clearVoiceDraft} />
                      )}
                      {view === "models" && <ModelsPage />}
                    </div>
                  )}
                </main>
                </PageBarSlot.Provider>

                <PlayerDock />
              </SidebarInset>
            </SidebarProvider>
            <StatusBar
              health={health}
              reachable={reachable}
              onOpenModels={() => setView("models")}
              onRunSetup={() => setPhase("setup")}
              onOpenTranscript={openTranscript}
            />
          </div>
        </AudioProvider>
        </RecorderProvider>
        </ConfirmProvider>
      </ToastProvider>
    </TooltipProvider>
  );
}
