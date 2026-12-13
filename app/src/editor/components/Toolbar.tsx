import { useState } from "react";
import {
  Activity,
  ArrowLeftToLine,
  Check,
  ChevronDown,
  Download,
  FolderKanban,
  Loader2,
  PanelRight,
  Plus,
  Redo2,
  Scissors,
  Space,
  Trash2,
  Undo2,
  VolumeX,
} from "lucide-react";
import { IconButton, PageHeader, cx } from "../../components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEditor } from "../store";
import { useLayout } from "../useLayout";
import * as ops from "../ops";
import type { TrackKind } from "../../lib/types";
import { ExportDialog } from "./ExportDialog";
import { SilenceDialog } from "./SilenceDialog";
import { LoudnessDialog } from "./LoudnessDialog";
import { useT, type MessageKey } from "@/i18n";

const TRACK_KINDS: { value: TrackKind; label: MessageKey; color: string }[] = [
  { value: "voice", label: "track.voice", color: "var(--vc-track-voice)" },
  { value: "music", label: "track.music", color: "var(--vc-track-music)" },
  { value: "sfx", label: "track.sfx", color: "var(--vc-track-sfx)" },
  { value: "other", label: "track.other", color: "var(--vc-track-generic)" },
];

/**
 * The editor's chrome: the page bar (project switcher, name, save state and the
 * one primary action) and the tool strip under it. Everything that acts on the
 * selected clip or range is here; everything that changes the view lives in the
 * timeline's own strip.
 */
export function Toolbar({
  onOpenProjects,
  mediaOpen,
  onToggleMedia,
  inspectorOpen,
  onToggleInspector,
  compact,
}: {
  onOpenProjects: () => void;
  mediaOpen: boolean;
  onToggleMedia: () => void;
  /** Only set when the window is too narrow to dock the inspector. */
  inspectorOpen?: boolean;
  onToggleInspector?: () => void;
  /** Overlay mode: labels drop to icons and the panels become drawers. */
  compact?: boolean;
}) {
  const t = useT();
  const editor = useEditor();
  const { durations, layout } = useLayout();
  const data = editor.state.data;
  const [showExport, setShowExport] = useState(false);
  const [showSilence, setShowSilence] = useState(false);
  const [showLoudness, setShowLoudness] = useState(false);
  const selectedClipId = [...editor.state.selection.clipIds][0];
  const range = editor.state.range;
  const saveState = editor.state.saveState;

  // Ranges/playhead are timeline time (0 = start of the intro, matching the
  // ruler); clip positions are body time — convert before touching clips.
  function deleteRange() {
    if (!range) return;
    editor.apply(
      ops.deleteRange(data, range.start - layout.bodyOffset, range.end - layout.bodyOffset, durations, range.trackIds),
    );
    editor.selectRange(null);
  }

  function rippleDeleteRange() {
    if (!range) return;
    editor.apply(
      ops.rippleDeleteRange(
        data, range.start - layout.bodyOffset, range.end - layout.bodyOffset, durations, range.trackIds,
      ),
    );
    editor.selectRange(null);
  }

  function insertSilence(seconds: number) {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    editor.apply(ops.insertSilence(data, editor.state.playhead - layout.bodyOffset, seconds, range?.trackIds));
  }

  const toolButton = "text-muted-foreground hover:text-foreground";

  return (
    <>
      {/* Project identity and the one primary action live in the window's top row. */}
      <PageHeader
        leading={
          <Button size="xs" variant="secondary" onClick={onOpenProjects} title={t("toolbar.projects")}>
            <FolderKanban className="size-3.5" />
            <span>{t("toolbar.projects")}</span>
          </Button>
        }
        title={
          <input
            value={editor.state.projectName}
            onChange={(e) => editor.rename(e.target.value)}
            aria-label={t("toolbar.projectName")}
            className="vc-no-drag pointer-events-auto max-w-[240px] truncate rounded-sm bg-transparent text-[14px] font-semibold text-foreground outline-none focus:bg-(--vc-well) focus:px-2"
          />
        }
        actions={
          <>
            <span className="mr-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              {saveState === "saving" ? (
                <>
                  <Loader2 className="size-3 animate-spin" /> {t("toolbar.saving")}
                </>
              ) : saveState === "error" ? (
                <span className="text-destructive">{t("toolbar.saveError")}</span>
              ) : (
                <>
                  <Check className="size-3 text-pulse-green" /> {t("toolbar.saved")}
                </>
              )}
            </span>
            <Button
              size="sm"
              className="vc-cta"
              onClick={() => setShowExport(true)}
              disabled={!editor.state.projectName.trim()}
            >
              <Download className="size-3.5" /> {t("toolbar.export")}
            </Button>
          </>
        }
      />

      {/* Tool strip: one fixed-height row; the tools scroll sideways rather
          than wrapping, while the panel toggles stay pinned right. */}
      <div className="relative z-20 flex h-10 shrink-0 items-center gap-1 border-b border-border bg-card/60 pr-2.5 pl-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        <Button
          size="xs"
          variant={mediaOpen ? "secondary" : "ghost"}
          onClick={onToggleMedia}
          aria-pressed={mediaOpen}
          title={mediaOpen ? t("toolbar.hideMedia") : t("toolbar.showMedia")}
          className={cx(mediaOpen && "border-(--vc-primary-border) text-primary")}
        >
          <FolderKanban className="size-3.5" />
          <span>{t("toolbar.media")}</span>
        </Button>

        <Divider />

        <IconButton label={t("toolbar.undo")} size="icon-xs" disabled={!editor.canUndo} onClick={editor.undo}>
          <Undo2 className="size-3.5" />
        </IconButton>
        <IconButton label={t("toolbar.redo")} size="icon-xs" disabled={!editor.canRedo} onClick={editor.redo}>
          <Redo2 className="size-3.5" />
        </IconButton>

        <Divider />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="secondary">
              <Plus className="size-3" />
              {t("toolbar.addTrack")}
              <ChevronDown className="size-3 opacity-70" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {TRACK_KINDS.map((kind) => (
              <DropdownMenuItem
                key={kind.value}
                onSelect={() => editor.apply(ops.addTrack(data, kind.value))}
              >
                <span className="size-2 rounded-full" style={{ backgroundColor: kind.color }} />
                {t(kind.label)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <Divider />

        <Button
          size="xs"
          variant="ghost"
          className={toolButton}
          disabled={!selectedClipId}
          onClick={() => setShowSilence(true)}
          title={t("toolbar.removeSilence.tip")}
        >
          <VolumeX className="size-3.5" />
          <span>{t("toolbar.removeSilence")}</span>
        </Button>

        <IconButton
          label={t("toolbar.deleteClip")}
          size="icon-xs"
          disabled={!selectedClipId}
          className="hover:text-destructive"
          onClick={() => {
            if (selectedClipId) {
              editor.apply(ops.removeClip(data, selectedClipId));
              editor.selectClip(null);
            }
          }}
        >
          <Trash2 className="size-3.5" />
        </IconButton>
        <IconButton
          label={t("toolbar.deleteRange")}
          size="icon-xs"
          disabled={!range}
          onClick={deleteRange}
        >
          <Scissors className="size-3.5" />
        </IconButton>
        <IconButton
          label={t("toolbar.rippleDelete")}
          size="icon-xs"
          disabled={!range}
          onClick={rippleDeleteRange}
        >
          <ArrowLeftToLine className="size-3.5" />
        </IconButton>

        <InsertSilence onInsert={insertSilence} />

        <Button size="xs" variant="ghost" className={toolButton} onClick={() => setShowLoudness(true)}>
          <Activity className="size-3.5" />
          <span>{t("toolbar.loudness")}</span>
        </Button>
        </div>

        <div className="ml-1 flex shrink-0 items-center gap-1">
          {compact && (
            <span className="mr-1 hidden font-mono text-[9.5px] text-muted-foreground min-[1280px]:inline">
              {t("toolbar.overlayMode")}
            </span>
          )}
          {onToggleInspector && (
            <Button
              size="xs"
              variant={inspectorOpen ? "secondary" : "ghost"}
              aria-pressed={inspectorOpen}
              className={cx(inspectorOpen ? "border-(--vc-primary-border) text-primary" : toolButton)}
              onClick={onToggleInspector}
            >
              <PanelRight className="size-3.5" />
              <span>{t("toolbar.inspector")}</span>
            </Button>
          )}
        </div>
      </div>

      {showExport && <ExportDialog onClose={() => setShowExport(false)} />}
      {showSilence && <SilenceDialog onClose={() => setShowSilence(false)} />}
      {showLoudness && <LoudnessDialog onClose={() => setShowLoudness(false)} />}
    </>
  );
}

/** The hairline between tool groups. */
function Divider() {
  return <div className="mx-1 h-4 w-px shrink-0 bg-border" />;
}

/** Opens a gap at the playhead — a popover instead of the old `window.prompt`. */
function InsertSilence({ onInsert }: { onInsert: (seconds: number) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("1");

  function submit(event: React.FormEvent) {
    event.preventDefault();
    onInsert(Number(value));
    setOpen(false);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="xs" variant="ghost" className="text-muted-foreground hover:text-foreground" title={t("toolbar.insertSilence.tip")}>
          <Space className="size-3.5" />
          <span>{t("toolbar.insertSilence")}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <form onSubmit={submit} className="space-y-3">
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            {t("toolbar.insertSilence.prompt")}
          </p>
          <div className="flex items-center gap-2">
            <Input
              autoFocus
              type="number"
              min={0.1}
              step={0.1}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="h-7 font-mono text-xs"
            />
            <span className="text-[11px] text-muted-foreground">s</span>
          </div>
          <div className="flex justify-end gap-1.5">
            <Button type="button" size="xs" variant="ghost" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="xs" disabled={!(Number(value) > 0)}>
              {t("toolbar.insert")}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}