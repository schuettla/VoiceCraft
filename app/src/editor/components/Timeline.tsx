import { useMemo, useRef } from "react";
import { Flag, Magnet, Minus, Plus, Repeat, Scissors } from "lucide-react";
import { formatDuration } from "../../lib/format";
import { IconButton } from "../../components/common";
import { Slider } from "@/components/ui/slider";
import { useEditor } from "../store";
import { useMedia } from "../MediaContext";
import { useLayout } from "../useLayout";
import * as ops from "../ops";
import { HEADER_WIDTH, MAX_ZOOM, MIN_ZOOM, RULER_HEIGHT, TRACK_HEIGHT } from "../constants";
import { TrackLane } from "./TrackLane";
import { IntroOutroBlock, IntroOutroPicker } from "./IntroOutroSlot";
import { useT } from "@/i18n";

export function Timeline() {
  const t = useT();
  const editor = useEditor();
  const media = useMedia();
  const { layout } = useLayout();
  const data = editor.state.data;
  const zoom = editor.state.zoom;
  const scrollRef = useRef<HTMLDivElement>(null);

  const clipsByTrack = useMemo(() => {
    const map = new Map<string, typeof data.clips>();
    for (const clip of data.clips) map.set(clip.track_id, [...(map.get(clip.track_id) ?? []), clip]);
    return map;
  }, [data.clips]);

  const contentWidth = HEADER_WIDTH + Math.max(400, (layout.totalDuration + 15) * zoom);
  const lanesHeight = data.tracks.length * TRACK_HEIGHT;
  const contentHeight = RULER_HEIGHT + lanesHeight;

  /** Client X → timeline time (0 = start of the intro). */
  function pixelToTime(clientX: number): number {
    const el = scrollRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft - HEADER_WIDTH;
    return Math.max(0, x / zoom);
  }

  function seekFromEvent(e: React.MouseEvent) {
    editor.setPlayhead(pixelToTime(e.clientX));
  }

  /** Ctrl/Cmd+wheel zooms around the cursor instead of scrolling — the time
   * under the pointer stays put by adjusting scrollLeft to match. */
  function onWheel(e: React.WheelEvent) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const el = scrollRef.current;
    if (!el) return;
    const timeAtCursor = pixelToTime(e.clientX);
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    editor.setZoom(nextZoom);
    requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, timeAtCursor * nextZoom - (e.clientX - el.getBoundingClientRect().left) + HEADER_WIDTH);
    });
  }

  function trackIdUnder(clientX: number, clientY: number): string | undefined {
    return document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-track-id]")?.dataset.trackId;
  }

  /** Drag on empty lane space selects a time range across the spanned tracks;
   * a plain click there (no movement) seeks and clears selection instead. */
  function onLanesMouseDown(e: React.MouseEvent) {
    if (editor.state.tool === "razor") return;
    const startTrackId = trackIdUnder(e.clientX, e.clientY);
    if (!startTrackId) return; // clicked a track header or another control
    const startX = e.clientX;
    const startTime = pixelToTime(startX);
    let moved = false;

    function onMove(ev: MouseEvent) {
      if (!moved && Math.abs(ev.clientX - startX) < 3) return;
      moved = true;
      const endTime = pixelToTime(ev.clientX);
      const endTrackId = trackIdUnder(ev.clientX, ev.clientY) ?? startTrackId;
      const startIdx = data.tracks.findIndex((t) => t.id === startTrackId);
      const endIdx = data.tracks.findIndex((t) => t.id === endTrackId);
      const lo = Math.max(0, Math.min(startIdx, endIdx));
      const hi = Math.max(startIdx, endIdx);
      const trackIds = data.tracks.slice(lo, hi + 1).map((t) => t.id);
      editor.selectRange({ trackIds, start: Math.min(startTime, endTime), end: Math.max(startTime, endTime) });
    }
    function onUp() {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (!moved) {
        editor.selectRange(null);
        editor.setPlayhead(startTime);
      }
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  const range = editor.state.range;
  const rangeTop = range
    ? RULER_HEIGHT + Math.min(...range.trackIds.map((id) => data.tracks.findIndex((t) => t.id === id))) * TRACK_HEIGHT
    : 0;
  const rangeHeight = range ? range.trackIds.length * TRACK_HEIGHT : 0;
  const loop = editor.state.loop;

  const ticks = useMemo(() => {
    const step = zoom > 80 ? 1 : zoom > 30 ? 5 : zoom > 10 ? 15 : 60;
    const count = Math.ceil(layout.totalDuration + 15);
    const marks: number[] = [];
    for (let t = 0; t <= count; t += step) marks.push(t);
    return marks;
  }, [zoom, layout.totalDuration]);

  const { intro, outro } = data;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-ink-900">
      {/* Controls strip: the view's own tools, left; scale, right. */}
      <div className="@container shrink-0 border-b border-border bg-ink-850">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2 px-2.5 py-0.5 text-[11px]">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <IconButton
            size="icon-xs"
            label={t("timeline.razor")}
            active={editor.state.tool === "razor"}
            onClick={() => editor.setTool(editor.state.tool === "razor" ? "select" : "razor")}
          >
            <Scissors className="size-3.5" />
          </IconButton>
          <IconButton
            size="icon-xs"
            label={editor.state.snapEnabled ? t("timeline.snapOn") : t("timeline.snapOff")}
            active={editor.state.snapEnabled}
            onClick={() => editor.setSnap(!editor.state.snapEnabled)}
          >
            <Magnet className="size-3.5" />
          </IconButton>
          <IconButton
            size="icon-xs"
            label={loop ? t("timeline.clearLoop") : t("timeline.loopRange")}
            disabled={!loop && !range}
            active={!!loop}
            onClick={() => editor.setLoop(loop ? null : range ? { start: range.start, end: range.end } : null)}
          >
            <Repeat className="size-3.5" />
          </IconButton>

          <div className="mx-1 h-3.5 w-px shrink-0 bg-border" />

          {!intro.asset_id && (
            <IntroOutroPicker
              kind="intro"
              options={media.intros}
              onChange={(patch) => editor.apply(ops.setIntro(data, patch))}
            />
          )}
          {!outro.asset_id && (
            <IntroOutroPicker
              kind="outro"
              options={media.outros}
              onChange={(patch) => editor.apply(ops.setOutro(data, patch))}
            />
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <IconButton label={t("timeline.zoomOut")} size="icon-xs" onClick={() => editor.setZoom((z) => Math.max(MIN_ZOOM, z / 1.4))}>
            <Minus className="size-3" />
          </IconButton>
          <div className="w-14 @[34rem]:w-20">
            <Slider
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={1}
              value={[zoom]}
              onValueChange={([next]) => editor.setZoom(next)}
              aria-label={t("timeline.zoom")}
            />
          </div>
          <IconButton label={t("timeline.zoomIn")} size="icon-xs" onClick={() => editor.setZoom((z) => Math.min(MAX_ZOOM, z * 1.4))}>
            <Plus className="size-3" />
          </IconButton>
          <span className="hidden w-12 text-right font-mono text-[10px] tabular-nums text-muted-foreground @[34rem]:inline">
            {t("timeline.pxPerSecond", { value: Math.round(zoom) })}
          </span>
          <div className="h-3.5 w-px bg-border" />
          <span
            className="font-mono text-[10.5px] tabular-nums text-ink-200"
            title={t("timeline.total", { length: formatDuration(layout.totalDuration) })}
          >
            {formatDuration(layout.totalDuration)}
          </span>
        </div>
      </div>
      </div>

      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-auto vc-studio-grid" onWheel={onWheel}>
        <div className="relative" style={{ width: contentWidth, height: contentHeight }}>
          {/* Ruler: the tracks bar on the left, the time scale on the right. */}
          <div
            className="sticky top-0 z-30 flex border-b border-border bg-ink-850/95"
            style={{ height: RULER_HEIGHT }}
          >
            <div
              className="sticky left-0 z-20 flex shrink-0 items-center justify-between gap-1 overflow-hidden border-r border-border bg-ink-850 px-2.5"
              style={{ width: HEADER_WIDTH }}
            >
              <span className="vc-micro shrink-0 text-muted-foreground">{t("tracks.title")}</span>
              <button
                type="button"
                onClick={() => editor.apply(ops.addMarker(data, editor.state.playhead))}
                title={`${t("tracks.addMarker")} (M)`}
                className="inline-flex shrink-0 items-center gap-1 rounded-sm px-1 py-0.5 text-[10px] whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground"
              >
                <Flag className="size-3" />
                {t("tracks.addMarker")}
              </button>
            </div>
            <div className="relative flex-1 cursor-pointer" onClick={seekFromEvent}>
              {ticks.map((t) => (
                <div
                  key={t}
                  className="pointer-events-none absolute top-0 bottom-0 border-l border-border/80 pl-1"
                  style={{ left: t * zoom }}
                >
                  <span className="font-mono text-[9.5px] tabular-nums text-muted-foreground">
                    {formatDuration(t)}
                  </span>
                </div>
              ))}

              {/* the loop, as a strip along the top of the scale */}
              {loop && (
                <div
                  className="pointer-events-none absolute top-0 h-2 bg-lavender/80"
                  style={{ left: loop.start * zoom, width: Math.max(2, (loop.end - loop.start) * zoom) }}
                />
              )}

              {data.markers.map((marker) => (
                <div
                  key={marker.id}
                  className="absolute top-0 bottom-0 z-10 flex items-start"
                  style={{ left: marker.time * zoom }}
                  title={t("timeline.marker")}
                >
                  <span className="h-full w-px bg-lavender/70" />
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      editor.setPlayhead(marker.time);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      editor.apply(ops.removeMarker(data, marker.id));
                    }}
                    className="mt-0.5 rounded-r-xs bg-lavender px-1 py-px text-[8.5px] font-semibold whitespace-nowrap text-black"
                  >
                    {marker.label || t("timeline.marker.short")}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* vertical grid, so a drop lands where the eye expects */}
          {ticks.map((t) => (
            <div
              key={`grid-${t}`}
              className="pointer-events-none absolute w-px bg-border/35"
              style={{ left: HEADER_WIDTH + t * zoom, top: RULER_HEIGHT, height: lanesHeight }}
            />
          ))}

          {/* range selection */}
          {range && (
            <div
              className="pointer-events-none absolute z-10 border-x border-lavender/70 bg-lavender/14"
              style={{
                left: HEADER_WIDTH + range.start * zoom,
                width: Math.max(1, (range.end - range.start) * zoom),
                top: rangeTop,
                height: rangeHeight,
              }}
            />
          )}
          {/* loop range */}
          {loop && (
            <div
              className="pointer-events-none absolute z-10 border-x-2 border-lavender/50 bg-lavender/5"
              style={{ left: HEADER_WIDTH + loop.start * zoom, width: Math.max(1, (loop.end - loop.start) * zoom), top: RULER_HEIGHT, height: lanesHeight }}
            />
          )}

          {/* tracks */}
          <div onMouseDown={onLanesMouseDown}>
            {data.tracks.map((track) => (
              <TrackLane
                key={track.id}
                track={track}
                otherTracks={data.tracks.filter((t) => t.id !== track.id)}
                clips={clipsByTrack.get(track.id) ?? []}
                zoom={zoom}
                bodyOffset={layout.bodyOffset}
                height={TRACK_HEIGHT}
                pixelToTime={pixelToTime}
              />
            ))}
          </div>

          {/* intro / outro overlays */}
          {intro.asset_id && lanesHeight > 0 && (
            <IntroOutroBlock
              kind="intro"
              slot={{ ...intro, asset_id: intro.asset_id }}
              left={HEADER_WIDTH}
              top={RULER_HEIGHT + 4}
              width={layout.introLen * zoom}
              height={lanesHeight - 8}
              duration={layout.introLen}
              onChange={(patch, coalesce) => editor.apply(ops.setIntro(data, patch), { coalesce })}
            />
          )}
          {outro.asset_id && lanesHeight > 0 && (
            <IntroOutroBlock
              kind="outro"
              slot={{ ...outro, asset_id: outro.asset_id }}
              left={HEADER_WIDTH + layout.outroStart * zoom}
              top={RULER_HEIGHT + 4}
              width={layout.outroLen * zoom}
              height={lanesHeight - 8}
              duration={layout.outroLen}
              onChange={(patch, coalesce) => editor.apply(ops.setOutro(data, patch), { coalesce })}
            />
          )}

          {/* playhead */}
          <div
            className="pointer-events-none absolute top-0 z-20 w-[1.5px] bg-primary"
            style={{ left: HEADER_WIDTH + editor.state.playhead * zoom, height: contentHeight }}
          >
            <span className="absolute -left-[4.5px] top-0 size-2.5 rotate-45 rounded-[1px] bg-primary" />
          </div>
        </div>
      </div>
    </div>
  );
}
