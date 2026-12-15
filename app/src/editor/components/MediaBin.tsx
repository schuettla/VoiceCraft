import { useState } from "react";
import { Captions } from "lucide-react";
import { api } from "../../lib/api";
import { formatDuration } from "../../lib/format";
import { useToast } from "../../components/Toaster";
import { TrackRow } from "../../components/TrackRow";
import { Badge, Empty, IconButton, OptionSelect } from "../../components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PlusIcon, SearchIcon, TrashIcon } from "../../components/icons";
import { useMedia, MEDIA_KIND_LABEL, type MediaClip } from "../MediaContext";
import { useEditor } from "../store";
import * as ops from "../ops";
import { useT } from "@/i18n";

export const MEDIA_DRAG_MIME = "application/x-voicecraft-media-key";

type Filter = "all" | "voices" | "music" | "sfx" | "io" | "clips" | "outputs";

/** The left panel: every source in the app, searchable, draggable onto the
 * timeline. Doubles as the intro/outro/clip import point (button + OS drop). */
export function MediaBin({ onOpenTranscript }: { onOpenTranscript: (id: string) => void }) {
  const t = useT();
  const media = useMedia();
  const editor = useEditor();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [importing, setImporting] = useState(false);
  // The clip being handed to Transcribe, so a second click can't start it twice.
  const [transcribing, setTranscribing] = useState<string | null>(null);

  const visible = media.clips.filter((c) => {
    if (filter === "voices" && c.kind !== "voice") return false;
    if (filter === "music" && c.kind !== "music") return false;
    if (filter === "sfx" && c.kind !== "sfx") return false;
    if (filter === "io" && c.kind !== "intro" && c.kind !== "outro") return false;
    if (filter === "clips" && c.kind !== "clip") return false;
    if (filter === "outputs" && c.kind !== "output") return false;
    const needle = query.trim().toLowerCase();
    return !needle || c.title.toLowerCase().includes(needle);
  });

  const firstTrack = editor.state.data.tracks[0]?.id;

  function addSelectedTo(clip: MediaClip) {
    if (!firstTrack) return;
    editor.apply(ops.addClip(editor.state.data, firstTrack, clip.ref, 0, clip.duration ?? 0));
  }

  async function transcribe(clip: MediaClip) {
    setTranscribing(clip.key);
    try {
      const created = await api.createTranscript(
        clip.ref.generation_id ? { generation_id: clip.ref.generation_id } : { asset_id: clip.ref.asset_id! },
      );
      onOpenTranscript(created.id);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setTranscribing(null);
    }
  }

  async function onDropFiles(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      const form = new FormData();
      form.set("name", file.name.replace(/\.[^.]+$/, ""));
      form.set("kind", "clip");
      form.set("file", file);
      try {
        await media.uploadAsset(form);
      } catch (error) {
        toast((error as Error).message, "error");
      }
    }
  }

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col border-r border-border bg-card"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          void onDropFiles(e.dataTransfer.files);
        }
      }}
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border px-3">
        <span className="vc-micro text-ink-200">{t("media.title")}</span>
        <Button size="xs" variant="secondary" onClick={() => setImporting((v) => !v)}>
          <PlusIcon className="size-3" /> {t("media.import.short")}
        </Button>
      </div>

      <div className="shrink-0 space-y-1.5 border-b border-border/70 p-2">
        {importing && <ImportForm onDone={() => setImporting(false)} />}

        <div className="relative">
          <SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            placeholder={t("media.search")}
            onChange={(e) => setQuery(e.target.value)}
            className="h-7 pl-7 text-xs"
          />
        </div>
        <OptionSelect
          size="sm"
          value={filter}
          onChange={(value) => setFilter(value as Filter)}
          className="w-full"
          options={[
            { value: "all", label: t("media.filter.all") },
            { value: "voices", label: t("media.filter.voices") },
            { value: "music", label: t("media.filter.music") },
            { value: "sfx", label: t("media.filter.sfx") },
            { value: "io", label: t("media.filter.io") },
            { value: "clips", label: t("media.filter.clips") },
            { value: "outputs", label: t("media.filter.outputs") },
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto">
        {visible.length === 0 ? (
          <Empty>{t("media.empty")}</Empty>
        ) : (
          visible.map((clip) => (
            <div
              key={clip.key}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(MEDIA_DRAG_MIME, clip.key);
                e.dataTransfer.effectAllowed = "copy";
              }}
              className="cursor-grab active:cursor-grabbing"
            >
              <TrackRow
                variant="compact"
                track={{ id: clip.key, path: clip.path, title: clip.title }}
                badge={clip.kind !== "voice" ? <Badge tone="neutral">{t(MEDIA_KIND_LABEL[clip.kind])}</Badge> : undefined}
                meta={formatDuration(clip.duration)}
                actions={
                  <>
                    <IconButton label={t("media.addToTimeline")} size="icon-xs" onClick={() => addSelectedTo(clip)}>
                      <PlusIcon className="size-3.5" />
                    </IconButton>
                    <IconButton
                      label={t("transcribe.fromLibrary")}
                      size="icon-xs"
                      disabled={transcribing !== null}
                      onClick={() => void transcribe(clip)}
                    >
                      <Captions className="size-3.5" />
                    </IconButton>
                    {clip.assetId && (
                      <IconButton
                        label={t("common.delete")}
                        size="icon-xs"
                        className="hover:text-coral-red"
                        onClick={() => media.deleteAsset(clip.assetId!)}
                      >
                        <TrashIcon className="size-3.5" />
                      </IconButton>
                    )}
                  </>
                }
              />
            </div>
          ))
        )}
      </div>

      <div className="shrink-0 border-t border-border/70 px-2.5 py-1.5 text-center text-[10px] text-muted-foreground">
        {t("media.dropHint")}
      </div>
    </div>
  );
}

function ImportForm({ onDone }: { onDone: () => void }) {
  const t = useT();
  const media = useMedia();
  const toast = useToast();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"clip" | "intro" | "outro">("clip");
  const [busy, setBusy] = useState(false);

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem("file") as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.set("name", name || file.name.replace(/\.[^.]+$/, ""));
      form.set("kind", kind);
      form.set("file", file);
      await media.uploadAsset(form);
      toast(t("media.import.done"), "success");
      onDone();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={upload} className="space-y-2 border-b pb-3">
      <div className="flex gap-1.5">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("media.import.name")}
          className="h-8 min-w-0 flex-1"
        />
        <OptionSelect
          size="sm"
          className="w-24"
          value={kind}
          onChange={(value) => setKind(value as typeof kind)}
          options={[
            { value: "clip", label: t("media.import.kind.clip") },
            { value: "intro", label: t("media.import.kind.intro") },
            { value: "outro", label: t("media.import.kind.outro") },
          ]}
        />
      </div>
      <Input type="file" name="file" accept="audio/*" className="h-8 text-xs" />
      <Button type="submit" size="sm" className="w-full" disabled={busy}>
        {busy ? t("media.import.uploading") : t("media.import.add")}
      </Button>
    </form>
  );
}
