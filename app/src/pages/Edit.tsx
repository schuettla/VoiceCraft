import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import type { Project, ProjectSummary } from "../lib/types";
import { useToast } from "../components/Toaster";
import { SpinnerIcon } from "../components/icons";
import { useConfirm } from "../components/Confirm";
import { MediaProvider } from "../editor/MediaContext";
import { EditorProvider } from "../editor/store";
import { EngineProvider } from "../editor/EngineContext";
import { useLayout } from "../editor/useLayout";
import { emptyProject } from "../editor/ops";
import { Toolbar } from "../editor/components/Toolbar";
import { MediaBin } from "../editor/components/MediaBin";
import { Timeline } from "../editor/components/Timeline";
import { Inspector } from "../editor/components/Inspector";
import { Transport } from "../editor/components/Transport";
import { KeyboardShortcuts } from "../editor/components/KeyboardShortcuts";
import { ProjectDialog } from "../editor/components/ProjectDialog";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

/* A full local multitrack audio editor: load generated clips and imported
 * audio onto a waveform timeline, arrange/trim/fade them, keep a pinned
 * intro/outro, mix multiple tracks with ducking, run ffmpeg effects, and
 * export — all backed by a saved, autosaving project (see backend's
 * EditProject + utils/timeline.py). This page just bootstraps the most
 * recent project and lays out the editor's panels; the real state lives in
 * editor/store.tsx. */

/** Workspace width below which the side panels stop being docked. */
const NARROW = 1020;
const DRAWER = "absolute inset-y-0 z-40 shadow-2xl shadow-black/70";

export function EditPage({ onOpenTranscript }: { onOpenTranscript: (id: string) => void }) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [summaries, setSummaries] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  const [showProjects, setShowProjects] = useState(false);
  const [mediaOpen, setMediaOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  // Media bin + inspector would leave the timeline about 160px at the minimum
  // window size. Below NARROW the two panels become drawers over the timeline
  // (one at a time).
  const [workspace, setWorkspace] = useState<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    if (!workspace) return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < NARROW));
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [workspace]);

  useEffect(() => {
    setMediaOpen(!narrow);
    setInspectorOpen(!narrow);
  }, [narrow]);

  const refreshList = useCallback(async () => {
    try {
      setSummaries(await api.listProjects());
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }, [toast]);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listProjects();
      setSummaries(list);
      if (list.length > 0) {
        setProject(await api.getProject(list[0].id));
      } else {
        setProject(await api.createProject(t("editor.untitled"), emptyProject()));
      }
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void bootstrap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function openProject(id: string) {
    setLoading(true);
    try {
      // Refresh the list too: names and timestamps change while editing.
      const [opened] = await Promise.all([api.getProject(id), refreshList()]);
      setProject(opened);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }

  async function newProject() {
    setLoading(true);
    try {
      const created = await api.createProject(t("editor.untitled"), emptyProject());
      setProject(created);
      await refreshList();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }

  async function deleteProjectById(id: string) {
    const target = summaries.find((s) => s.id === id);
    const ok = await confirm({
      title: t("editor.deleteProject.title", { name: target?.name ?? t("editor.thisProject") }),
      description: t("editor.deleteProject.body"),
      confirmLabel: t("editor.deleteProject.confirm"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.deleteProject(id);
      if (id === project?.id) await bootstrap();
      else await refreshList();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  if (loading || !project) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-muted-foreground">
        <SpinnerIcon /> {t("editor.loading")}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <MediaProvider>
        <EditorProvider
          key={project.id}
          projectId={project.id}
          projectName={project.name}
          initialData={project.data}
        >
          <EngineProvider>
            <KeyboardShortcuts />
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <Toolbar
                onOpenProjects={() => setShowProjects(true)}
                compact={narrow}
                mediaOpen={mediaOpen}
                onToggleMedia={() => {
                  setMediaOpen((v) => !v);
                  if (narrow) setInspectorOpen(false);
                }}
                inspectorOpen={inspectorOpen}
                onToggleInspector={() => {
                  setInspectorOpen((v) => !v);
                  if (narrow) setMediaOpen(false);
                }}
              />
              <div ref={setWorkspace} className="relative flex min-h-0 flex-1">
                {mediaOpen && (
                  <div className={cn("w-64 shrink-0", narrow && DRAWER, narrow && "left-0")}>
                    <MediaBin onOpenTranscript={onOpenTranscript} />
                  </div>
                )}
                <div className="flex min-w-0 flex-1 flex-col">
                  <Timeline />
                  <TransportBar />
                </div>
                {inspectorOpen && (
                  <div className={cn("w-80 shrink-0", narrow && DRAWER, narrow && "right-0 bg-background")}>
                    <Inspector />
                  </div>
                )}
              </div>
            </div>
          </EngineProvider>
        </EditorProvider>
      </MediaProvider>

      {showProjects && (
        <ProjectDialog
          summaries={summaries}
          currentId={project.id}
          onSelect={(id) => void openProject(id)}
          onCreate={() => void newProject()}
          onDelete={(id) => void deleteProjectById(id)}
          onClose={() => setShowProjects(false)}
        />
      )}
    </div>
  );
}

/** Reads the same layout the timeline uses, so the transport's total-duration
 * readout always matches what's on screen. */
function TransportBar() {
  return <Transport totalDuration={useLayout().layout.totalDuration} />;
}
