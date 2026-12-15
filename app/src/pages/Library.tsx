import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Captions,
  Copy,
  FileAudio,
  FilterX,
  Library as LibraryIcon,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Star,
  UserRound,
} from "lucide-react";
import { api } from "../lib/api";
import type { Generation, Profile } from "../lib/types";
import { formatBytes, formatDuration, formatTotal, formatWhen, truncate } from "../lib/format";
import {
  GROUP_LABEL,
  SORT_LABEL,
  TYPE_LABEL,
  groupItems,
  groupOptions,
  matches,
  sortItems,
  toItems,
  type Filters,
  type GroupBy,
  type LibraryItem,
  type SortBy,
  type StatusFilter,
  type TypeTab,
} from "../lib/library";
import { usePreferences } from "../lib/preferences";
import { useRemembered } from "../lib/remember";
import { useToast } from "../components/Toaster";
import { useConfirm } from "../components/Confirm";
import { useAudio } from "../components/AudioPlayer";
import { PeakStrip } from "../components/PeakStrip";
import { KindIcon } from "../components/KindIcon";
import { GenerationDetails } from "../components/GenerationDetails";
import { LibraryStatus, type StatusCounts } from "../components/LibraryStatus";
import type { GenerateHandoff } from "./Generate";
import {
  Badge,
  Empty,
  IconButton,
  OptionSelect,
  PageHeader,
  Segmented,
} from "../components/common";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { DownloadIcon, FolderIcon, SearchIcon, TrashIcon } from "../components/icons";
import { cn } from "@/lib/utils";
import { useT, type MessageKey } from "@/i18n";

const ACTIVE: Generation["status"][] = ["queued", "processing"];
/** The backend's ceiling for one list call (`routes/generate.py` LIST_MAX). */
const ALL_GENERATIONS = 100_000;

const TABS: readonly TypeTab[] = ["all", "speech", "music", "sfx", "export"];
const TAB_LABEL: Record<TypeTab, MessageKey> = { all: "library.type.all", ...TYPE_LABEL };
const GROUPS = Object.keys(GROUP_LABEL) as GroupBy[];
const SORTS = Object.keys(SORT_LABEL) as SortBy[];

const SEARCH_PLACEHOLDER: Record<TypeTab, MessageKey> = {
  all: "library.search.all",
  speech: "library.search.speech",
  music: "library.search.music",
  sfx: "library.search.sfx",
  export: "library.search.export",
};

const EMPTY_TAB: Record<TypeTab, MessageKey> = {
  all: "library.empty.all",
  speech: "library.empty.speech",
  music: "library.empty.music",
  sfx: "library.empty.sfx",
  export: "library.empty.exports",
};

const NO_FILTERS = { status: "all" as StatusFilter, voiceId: "", query: "", favoritesOnly: false };

/** The accent each kind of audio carries, on icons and waveforms. */
const KIND_COLOR: Record<string, string> = {
  speech: "var(--vc-track-voice)",
  music: "var(--vc-track-music)",
  sfx: "var(--vc-track-sfx)",
  export: "var(--color-signal-teal)",
};

/**
 * Everything the app has produced — generations and exports — as one searchable,
 * sortable, groupable, selectable list. *What* a thing is leads (the tabs); where
 * it stands (ready / generating / failed) is a quieter second filter.
 */
export function LibraryPage({
  onOpenInGenerate,
  onOpenTranscript,
}: {
  /** Send a clip or a script back to the Generate page. */
  onOpenInGenerate: (handoff: GenerateHandoff) => void;
  /** Show a transcript on the Transcribe page. */
  onOpenTranscript: (id: string) => void;
}) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const preferences = usePreferences();
  const audio = useAudio();

  const [generations, setGenerations] = useState<Generation[]>([]);
  const [exportedFiles, setExportedFiles] = useState<Awaited<ReturnType<typeof api.listAssets>>>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loaded, setLoaded] = useState(false);

  const [tab, setTab] = useRemembered<TypeTab>("voicecraft.library.tab", "all", TABS);
  const [groupChoice, setGroupChoice] = useRemembered<GroupBy>("voicecraft.library.group", "date", GROUPS);
  const [sort, setSort] = useRemembered<SortBy>("voicecraft.library.sort", "newest", SORTS);
  const [query, setQuery] = useState(NO_FILTERS.query);
  const [status, setStatus] = useState<StatusFilter>(NO_FILTERS.status);
  const [voiceId, setVoiceId] = useState(NO_FILTERS.voiceId);
  const [favoritesOnly, setFavoritesOnly] = useState(NO_FILTERS.favoritesOnly);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [gens, assets, people] = await Promise.all([
        // Everything: the Library filters, groups and counts the whole history.
        api.listGenerations(ALL_GENERATIONS),
        api.listAssets(),
        api.listProfiles(),
      ]);
      setGenerations(gens);
      setExportedFiles(assets.filter((a) => a.kind === "output"));
      setProfiles(people);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoaded(true);
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const pending = generations.some((g) => ACTIVE.includes(g.status));
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, [pending, refresh]);

  const voiceNames = useMemo(() => new Map(profiles.map((p) => [p.id, p.name])), [profiles]);
  const items = useMemo(
    () => toItems(generations, exportedFiles, voiceNames),
    // `t` changes with the language, which re-labels deleted voices.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [generations, exportedFiles, voiceNames, t],
  );

  // ---- filtering -----------------------------------------------------------
  // Exports are files: they have no status, voice or favorite to filter on.
  const onExports = tab === "export";
  const filters: Filters = {
    tab,
    status: onExports ? "all" : status,
    voiceId: tab === "speech" ? voiceId : "",
    query,
    favoritesOnly: onExports ? false : favoritesOnly,
  };

  const tabCounts = useMemo(() => {
    const counts = {} as Record<TypeTab, number>;
    for (const tabId of TABS) {
      const base: Filters = { ...filters, tab: tabId, status: "all", favoritesOnly: tabId === "export" ? false : favoritesOnly };
      counts[tabId] = items.filter((item) => matches(item, base)).length;
    }
    return counts;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, tab, query, favoritesOnly, voiceId]);

  const statusCounts = useMemo<StatusCounts>(() => {
    const counts: StatusCounts = { all: 0, ready: 0, active: 0, failed: 0 };
    for (const item of items) {
      if (!matches(item, filters, ["status"])) continue;
      counts.all += 1;
      counts[item.status] += 1;
    }
    return counts;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, tab, query, favoritesOnly, voiceId]);

  const visible = useMemo(
    () => sortItems(items.filter((item) => matches(item, filters)), sort),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, tab, status, query, favoritesOnly, voiceId, sort],
  );

  const groupChoices = groupOptions(tab);
  const group: GroupBy = groupChoices.includes(groupChoice) ? groupChoice : "date";
  // `t` is a dependency so group titles (dates, lengths) are rebuilt when the language changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const groups = useMemo(() => groupItems(visible, group, sort), [visible, group, sort, t]);
  const groupKey = (key: string) => `${group}:${key}`;

  const totalSeconds = visible.reduce((sum, item) => sum + (item.seconds ?? 0), 0);
  const anyFilter = !!query || status !== "all" || favoritesOnly || (tab === "speech" && !!voiceId);

  function clearFilters() {
    setQuery(NO_FILTERS.query);
    setStatus(NO_FILTERS.status);
    setVoiceId(NO_FILTERS.voiceId);
    setFavoritesOnly(NO_FILTERS.favoritesOnly);
  }

  function changeTab(next: TypeTab) {
    setTab(next);
    setSelected(new Set());
    anchor.current = null;
  }

  // ---- selection -----------------------------------------------------------
  // Only what is on screen counts as selected: a filter change must never leave
  // an invisible selection that a later "Delete" would take with it.
  const visibleIds = useMemo(() => visible.map((item) => item.id), [visible]);
  const selectedItems = useMemo(
    () => visible.filter((item) => selected.has(item.id)),
    [visible, selected],
  );

  // Order of the rows actually on screen — shift-click ranges follow it.
  const rowOrder = useMemo(
    () =>
      groups.flatMap((g) => (collapsed.has(`${group}:${g.key}`) ? [] : g.items.map((i) => i.id))),
    [groups, collapsed, group],
  );

  function select(id: string, next: boolean, range: boolean) {
    // Read now: the updater runs after the anchor has already moved to `id`.
    const previous = anchor.current;
    anchor.current = id;
    setSelected((current) => {
      const copy = new Set(current);
      const from = previous ? rowOrder.indexOf(previous) : -1;
      const to = rowOrder.indexOf(id);
      if (range && from !== -1 && to !== -1) {
        for (let i = Math.min(from, to); i <= Math.max(from, to); i += 1) {
          if (next) copy.add(rowOrder[i]);
          else copy.delete(rowOrder[i]);
        }
      } else if (next) copy.add(id);
      else copy.delete(id);
      return copy;
    });
  }

  // Radix reports the new value, not the click; the click handler runs first
  // and leaves the shift state here.
  const shiftHeld = useRef(false);
  function rowCheckbox(id: string) {
    return (
      <Checkbox
        checked={selected.has(id)}
        aria-label={t("row.select")}
        onClick={(event) => {
          event.stopPropagation(); // the row's own shift-click must not fire too
          shiftHeld.current = event.shiftKey;
        }}
        onCheckedChange={(next) => select(id, next === true, shiftHeld.current)}
        className="shrink-0"
      />
    );
  }

  function selectAllCheckbox() {
    const all = visible.length > 0 && selectedItems.length === visible.length;
    return (
      <Checkbox
        checked={all ? true : selectedItems.length > 0 ? "indeterminate" : false}
        disabled={visible.length === 0}
        onCheckedChange={() => setSelected(all ? new Set() : new Set(visibleIds))}
        aria-label={t("library.selectAll")}
        title={t("library.selectAll")}
        className="shrink-0"
      />
    );
  }

  function selectGroup(ids: string[], next: boolean) {
    setSelected((current) => {
      const copy = new Set(current);
      for (const id of ids) {
        if (next) copy.add(id);
        else copy.delete(id);
      }
      return copy;
    });
  }

  // ---- actions -------------------------------------------------------------
  async function deleteItems(targets: LibraryItem[], options?: { skipConfirm?: boolean }) {
    if (targets.length === 0) return;
    const favorites = targets.filter((item) => item.favorite).length;
    if (!options?.skipConfirm || favorites > 0) {
      const many = targets.length > 1;
      const ok = await confirm({
        title: many ? t("library.deleteMany", { count: targets.length }) : t("library.deleteOne"),
        description:
          (many ? t("library.deleteBody.many") : t("library.deleteBody.one")) +
          (favorites ? `\n${t("library.favoritesNote", { count: favorites })}` : ""),
        confirmLabel: t("common.delete"),
        destructive: true,
      });
      if (!ok) return;
    }
    const results = await Promise.allSettled(
      targets.map((item) => (item.asset ? api.deleteAsset(item.id) : api.deleteGeneration(item.id))),
    );
    const failed = results.filter((r) => r.status === "rejected").length;
    const done = targets.length - failed;
    if (done > 0) toast(t("library.deleted", { count: done }), "success");
    if (failed > 0) toast(t("library.deleteFailed", { count: failed }), "error");
    setSelected(new Set());
    await refresh();
  }

  async function setFavorite(ids: string[], favorite: boolean) {
    const before = generations;
    setGenerations((current) => current.map((g) => (ids.includes(g.id) ? { ...g, favorite } : g)));
    try {
      await Promise.all(ids.map((id) => api.setFavorite(id, favorite)));
    } catch (error) {
      setGenerations(before);
      toast((error as Error).message, "error");
    }
  }

  async function reveal(path: string) {
    try {
      await api.reveal(path);
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function exportItems(targets: LibraryItem[]) {
    const exportable = targets.filter((i) => i.generation?.audio_path && i.status === "ready");
    if (exportable.length === 0) return;
    let exported = 0;
    let last = "";
    for (const item of exportable) {
      try {
        // One at a time: each is an ffmpeg run, and a long list shouldn't queue them all at once.
        const asset = await api.convert({
          generation_id: item.id,
          output_format: preferences.default_output_format,
        });
        exported += 1;
        last = asset.name;
      } catch (error) {
        toast((error as Error).message, "error");
      }
    }
    if (exported > 0) {
      toast(exported === 1 ? t("library.exported", { name: last }) : t("library.exportedMany", { count: exported }), "success");
      await refresh();
    }
  }

  async function transcribe(source: { generation_id: string } | { asset_id: string }) {
    try {
      onOpenTranscript((await api.createTranscript(source)).id);
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(t("library.copied"), "success");
    } catch {
      toast(t("library.copyFailed"), "error");
    }
  }

  function toggleIn(setter: typeof setCollapsed, key: string) {
    setter((current) => {
      const copy = new Set(current);
      if (copy.has(key)) copy.delete(key);
      else copy.add(key);
      return copy;
    });
  }

  // Keyboard: Ctrl/Cmd+A selects everything shown, Esc clears, Delete removes.
  const keyState = useRef({ visibleIds, selectedItems, deleteItems });
  keyState.current = { visibleIds, selectedItems, deleteItems };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
        )
      ) {
        return;
      }
      const { visibleIds: ids, selectedItems: chosen, deleteItems: remove } = keyState.current;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setSelected(new Set(ids));
      } else if (event.key === "Escape") {
        setSelected(new Set());
      } else if ((event.key === "Delete" || event.key === "Backspace") && chosen.length > 0) {
        event.preventDefault();
        void remove(chosen);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- rendering -----------------------------------------------------------
  /** The little play / pause square every row starts with. */
  function playButton(track: { id: string } | null, onPlay: () => void, enabled = true) {
    const current = !!track && audio.track?.id === track.id;
    const playing = current && audio.playing;
    return (
      <button
        type="button"
        disabled={!enabled}
        onClick={(event) => {
          event.stopPropagation();
          onPlay();
        }}
        aria-label={playing ? t("player.pause") : t("player.play")}
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-sm border transition-colors disabled:opacity-35",
          current
            ? "border-primary bg-primary text-primary-foreground"
            : "border-border bg-card text-foreground enabled:hover:border-primary/60",
        )}
      >
        {playing ? (
          <Pause className="size-2.5 fill-current" />
        ) : (
          <Play className="ml-[1px] size-2.5 fill-current" />
        )}
      </button>
    );
  }

  function renderRow(item: LibraryItem) {
    const isSel = selected.has(item.id);
    const open = expanded.has(item.id);

    if (item.asset) {
      const asset = item.asset;
      const track = { id: asset.id, path: asset.path, title: asset.name, source: { asset_id: asset.id } };
      const current = audio.track?.id === asset.id;
      return (
        <div
          key={item.id}
          onClick={(event) => {
            if (event.shiftKey && !(event.target as HTMLElement).closest("button")) select(item.id, true, true);
          }}
          className={cn(
            "group flex h-10 items-center gap-3 px-4 text-xs transition-colors",
            isSel ? "bg-(--vc-primary-soft)/50" : current ? "bg-(--vc-primary-soft)/40" : "hover:bg-accent/35",
          )}
        >
          {rowCheckbox(item.id)}

          {playButton(track, () =>
            audio.play({
              id: asset.id,
              path: asset.path,
              title: asset.name,
              source: { asset_id: asset.id },
            }),
          )}
          <FileAudio className="size-3.5 shrink-0 text-(--color-signal-teal)" />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{asset.name}</span>
          <Badge tone="neutral" className="font-mono">
            {asset.format?.toUpperCase()}
          </Badge>
          <span className="hidden w-12 shrink-0 text-right font-mono text-[10.5px] tabular-nums text-muted-foreground md:inline">
            {asset.duration_seconds != null ? formatDuration(asset.duration_seconds) : "—"}
          </span>
          <span className="hidden w-16 shrink-0 text-right font-mono text-[10.5px] tabular-nums text-muted-foreground sm:inline">
            {formatBytes(asset.size_bytes)}
          </span>
          <span className="hidden w-24 shrink-0 truncate text-right text-[11px] text-muted-foreground lg:inline">
            {formatWhen(asset.created_at)}
          </span>
          <div className="flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
            <IconButton
              label={t("transcribe.fromLibrary")}
              size="icon-xs"
              onClick={() => transcribe({ asset_id: asset.id })}
            >
              <Captions />
            </IconButton>
            <IconButton label={t("library.showFile")} size="icon-xs" onClick={() => reveal(asset.path)}>
              <FolderIcon />
            </IconButton>
            <IconButton
              label={t("common.delete")}
              size="icon-xs"
              className="hover:text-coral-red"
              onClick={() => deleteItems([item], { skipConfirm: true })}
            >
              <TrashIcon />
            </IconButton>
          </div>
        </div>
      );
    }

    const g = item.generation!;
    const done = g.status === "completed" && !!g.audio_path;
    const active = item.status === "active";
    const profileExists = !!g.profile_id && voiceNames.has(g.profile_id);
    const color = KIND_COLOR[g.kind] ?? KIND_COLOR.speech;
    const track = done
      ? {
          id: g.id,
          source: { generation_id: g.id },
          path: g.audio_path!,
          title: truncate(g.text, 120),
          subtitle: item.voice ?? undefined,
        }
      : null;

    return (
      <div
        key={item.id}
        className={cn("group transition-colors", isSel ? "bg-(--vc-primary-soft)/50" : "hover:bg-accent/35")}
      >
        <div
          onClick={(event) => {
            if (event.shiftKey && !(event.target as HTMLElement).closest("button")) select(item.id, true, true);
          }}
          className="flex h-10 items-center gap-2.5 px-4 text-xs"
        >
          {rowCheckbox(item.id)}

          {playButton(track, () => track && audio.play(track), done)}

          {tab === "all" && (
            <KindIcon kind={g.kind} className="size-3" />
          )}

          <span
            className={cn("min-w-0 flex-1 truncate text-[12.5px]", done ? "text-foreground" : "text-ink-200")}
          >
            {truncate(g.text, 140)}
          </span>

          {item.status === "failed" && (
            <span className="max-w-[35%] truncate text-[11px] text-coral-red" title={g.error ?? undefined}>
              {g.error ?? t("library.failedDefault")}
            </span>
          )}

          {item.status === "failed" ? (
            <Badge tone="bad" dot>
              {t("library.failed")}
            </Badge>
          ) : active ? (
            <Badge tone="busy" dot pulse={g.status === "processing"}>
              {g.status === "processing" ? t("library.badge.processing") : t("library.badge.queued")}
            </Badge>
          ) : null}

          {done && (
            <span className="hidden w-20 shrink-0 opacity-75 lg:block">
              <PeakStrip
                source={{ generation_id: g.id }}
                height={16}
                color={color}
                progress={
                  audio.track?.id === g.id && audio.duration > 0 ? audio.time / audio.duration : 0
                }
              />
            </span>
          )}

          <span className="hidden max-w-[160px] truncate font-mono text-[10.5px] text-muted-foreground md:inline">
            {item.voice ?? item.engine}
          </span>
          <span className="w-10 shrink-0 text-right font-mono text-[10.5px] tabular-nums text-muted-foreground">
            {g.duration_seconds != null ? formatDuration(g.duration_seconds) : "—"}
          </span>
          <span className="w-9 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
            {g.format?.toUpperCase() ?? ""}
          </span>
          <span className="hidden w-16 shrink-0 truncate text-right text-[11px] text-muted-foreground md:inline">
            {formatWhen(g.created_at)}
          </span>

          {!done && <span className="size-5.5 shrink-0" aria-hidden />}
          {done && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void setFavorite([g.id], !item.favorite);
              }}
              aria-label={item.favorite ? t("library.removeFavorite") : t("library.addFavorite")}
              aria-pressed={item.favorite}
              className={cn(
                "rounded-sm p-1 transition-colors",
                item.favorite ? "text-primary" : "text-muted-foreground/50 hover:text-foreground",
              )}
            >
              <Star className={cn("size-3.5", item.favorite && "fill-current")} />
            </button>
          )}

          <IconButton
            label={open ? t("library.hideDetails") : t("library.showDetails")}
            size="icon-xs"
            active={open}
            onClick={() => toggleIn(setExpanded, item.id)}
          >
            <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />
          </IconButton>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("library.moreActions")}
                className="text-muted-foreground hover:text-foreground"
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => copyText(g.text)}>
                <Copy /> {g.kind === "speech" ? t("library.copyScript") : t("library.copyPrompt")}
              </DropdownMenuItem>
              {g.kind === "speech" && profileExists && (
                <DropdownMenuItem
                  onSelect={() => onOpenInGenerate({ kind: "script", profileId: g.profile_id!, text: g.text })}
                >
                  <UserRound /> {t("library.useVoiceScript")}
                </DropdownMenuItem>
              )}
              {g.kind !== "speech" && done && g.duration_seconds ? (
                <DropdownMenuItem
                  onSelect={() =>
                    onOpenInGenerate({
                      kind: "clip",
                      source: {
                        id: g.id,
                        kind: g.kind as "music" | "sfx",
                        text: g.text,
                        seconds: g.duration_seconds!,
                      },
                    })
                  }
                >
                  <Pencil /> {t("library.editClip")}
                </DropdownMenuItem>
              ) : null}
              {done && (
                <>
                  <DropdownMenuItem onSelect={() => transcribe({ generation_id: g.id })}>
                    <Captions /> {t("transcribe.fromLibrary")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => reveal(g.audio_path!)}>
                    <FolderIcon /> {t("library.showFile")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => exportItems([item])}>
                    <DownloadIcon />
                    {t("session.exportAs", { format: preferences.default_output_format.toUpperCase() })}
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => deleteItems([item], { skipConfirm: true })}>
                <TrashIcon /> {t("common.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {open && (
          <div className="border-t border-border/60 bg-(--vc-well) px-12 py-3">
            <GenerationDetails generation={g} voice={item.voice} />
          </div>
        )}
      </div>
    );
  }

  const exportableSelected = selectedItems.filter((i) => i.generation?.audio_path && i.status === "ready");
  const starrable = selectedItems.filter((i) => i.generation && i.status === "ready");
  const unstarring = starrable.length > 0 && starrable.every((i) => i.favorite);
  const groupedAndCollapsible = group !== "none" && groups.length > 0;
  const allCollapsed = groupedAndCollapsible && groups.every((g) => collapsed.has(groupKey(g.key)));

  return (
    <div className="flex h-full min-w-0 flex-col">
      <PageHeader
        title={t("library.title")}
        description={
          visible.length === 0
            ? t("library.nothing")
            : t("library.summary", { count: visible.length, total: formatTotal(totalSeconds) })
        }
      >
        <Segmented<TypeTab>
          size="sm"
          value={tab}
          onChange={changeTab}
          options={TABS.map((tabId) => ({
            value: tabId,
            label: t(TAB_LABEL[tabId]),
            badge: tabCounts[tabId],
          }))}
        />
      </PageHeader>

      {/* Selection bar takes the place of the filters while rows are picked. */}
      {selectedItems.length > 0 ? (
        <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-(--vc-primary-border) bg-(--vc-primary-soft) px-4">
          <div className="flex min-w-0 items-center gap-2.5 text-xs">
            {selectAllCheckbox()}
            <span className="font-mono font-semibold tabular-nums text-primary">
              {t("library.selected", { count: selectedItems.length })}
            </span>
            <span className="hidden truncate text-muted-foreground sm:inline">
              {t("library.rangeHint")}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {starrable.length > 0 && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void setFavorite(starrable.map((i) => i.id), !unstarring)}
              >
                <Star className={cn("size-3", unstarring && "fill-current")} />
                {unstarring ? t("library.unfavorite") : t("library.favorite")}
              </Button>
            )}
            {exportableSelected.length > 0 && (
              <Button size="xs" variant="outline" onClick={() => void exportItems(exportableSelected)}>
                <DownloadIcon className="size-3" />
                {t("library.exportFormat", { format: preferences.default_output_format.toUpperCase() })}
              </Button>
            )}
            <Button size="xs" variant="destructive" onClick={() => void deleteItems(selectedItems)}>
              <TrashIcon className="size-3" />
              {t("common.delete")}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setSelected(new Set())}>
              {t("library.clear")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card/40 px-4 py-2">
          {selectAllCheckbox()}
          <div className="relative min-w-[180px] max-w-xs flex-1">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            <Input
              type="search"
              value={query}
              placeholder={t(SEARCH_PLACEHOLDER[tab])}
              onChange={(e) => setQuery(e.target.value)}
              className="h-7 pl-8 text-xs"
            />
          </div>

          {tab === "speech" && (
            <OptionSelect
              value={voiceId || "__all"}
              onChange={(value) => setVoiceId(value === "__all" ? "" : value)}
              className="w-auto min-w-32"
              size="sm"
              options={[
                { value: "__all", label: t("library.allVoices") },
                ...profiles.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          )}

          {!onExports && (
            <button
              type="button"
              aria-pressed={favoritesOnly}
              onClick={() => setFavoritesOnly(!favoritesOnly)}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
                favoritesOnly
                  ? "border-(--vc-primary-border) bg-(--vc-primary-soft) text-primary"
                  : "border-border bg-secondary/50 text-muted-foreground hover:text-foreground",
              )}
            >
              <Star className={cn("size-3", favoritesOnly && "fill-current")} />
              {t("library.favorites")}
            </button>
          )}

          <div className="ml-auto flex items-center gap-2">
            <OptionSelect
              value={group}
              onChange={(value) => setGroupChoice(value as GroupBy)}
              className="w-auto min-w-36"
              size="sm"
              options={groupChoices.map((option) => ({ value: option, label: t(GROUP_LABEL[option]) }))}
            />
            {groupedAndCollapsible && groups.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setCollapsed(allCollapsed ? new Set() : new Set(groups.map((g) => groupKey(g.key))))
                }
                className="whitespace-nowrap px-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              >
                {allCollapsed ? t("library.expandAll") : t("library.collapseAll")}
              </button>
            )}
            <OptionSelect
              value={sort}
              onChange={(value) => setSort(value as SortBy)}
              className="w-auto min-w-28"
              size="sm"
              options={SORTS.map((option) => ({ value: option, label: t(SORT_LABEL[option]) }))}
            />
          </div>
        </div>
      )}

      {/* Where it stands: a separate, quieter strip. Files have no status. */}
      {!onExports && (
        <LibraryStatus
          counts={statusCounts}
          value={status}
          onChange={setStatus}
          onClearFailed={() =>
            void deleteItems(items.filter((i) => matches(i, filters, ["status"]) && i.status === "failed"))
          }
        />
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {visible.length === 0 ? (
          <Empty
            className="h-full"
            icon={
              onExports ? (
                <FileAudio className="size-5" />
              ) : favoritesOnly ? (
                <Star className="size-5" />
              ) : (
                <LibraryIcon className="size-5" />
              )
            }
            title={
              !loaded
                ? t("library.loading")
                : items.length === 0
                  ? t("library.empty.none")
                  : anyFilter
                    ? t("library.empty.filters")
                    : t(EMPTY_TAB[tab])
            }
            action={
              anyFilter && items.length > 0 ? (
                <Button size="sm" variant="outline" onClick={clearFilters}>
                  <FilterX className="size-3.5" /> {t("library.clearFilters")}
                </Button>
              ) : undefined
            }
          >
            {anyFilter && items.length > 0 && favoritesOnly && !query && status === "all"
              ? t("library.empty.favorites")
              : undefined}
          </Empty>
        ) : (
          groups.map((g) => {
            const grouped = group !== "none";
            const closed = grouped && collapsed.has(groupKey(g.key));
            const ids = g.items.map((i) => i.id);
            const picked = ids.filter((id) => selected.has(id)).length;
            return (
              <section key={g.key}>
                {grouped && (
                  <div className="sticky top-0 z-10 flex h-8 items-center gap-2.5 border-b border-border/80 bg-ink-900/95 px-4 text-xs backdrop-blur-sm">
                    <Checkbox
                      checked={picked === ids.length ? true : picked > 0 ? "indeterminate" : false}
                      onCheckedChange={(next) => selectGroup(ids, next === true)}
                      aria-label={t("library.selectAllIn", { group: g.label })}
                    />
                    <button
                      type="button"
                      aria-expanded={!closed}
                      onClick={() => toggleIn(setCollapsed, groupKey(g.key))}
                      className="flex min-w-0 items-center gap-1.5 font-semibold text-ink-200 transition-colors hover:text-foreground"
                    >
                      {closed ? (
                        <ChevronRight className="size-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="size-3.5 shrink-0" />
                      )}
                      <span className="truncate">{g.label}</span>
                    </button>
                    <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                      {g.items.length} · {formatTotal(g.seconds)}
                    </span>
                  </div>
                )}
                {!closed && (
                  <div className="divide-y divide-border/50">
                    {g.items.map((item) => renderRow(item))}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
