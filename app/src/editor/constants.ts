export const HEADER_WIDTH = 172;
export const TRACK_HEIGHT = 88;
export const RULER_HEIGHT = 28;
export const MIN_ZOOM = 4;
export const MAX_ZOOM = 300;

/** The colour each kind of track (and its clips) is drawn in. */
export const TRACK_COLOR = {
  voice: "var(--vc-track-voice)",
  music: "var(--vc-track-music)",
  sfx: "var(--vc-track-sfx)",
  other: "var(--vc-track-generic)",
} as const;
