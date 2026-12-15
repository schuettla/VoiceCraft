"""Pydantic request/response schemas for the HTTP API."""

from __future__ import annotations

import datetime as dt
import json
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

import config


class Engine(str, Enum):
    qwen = "qwen"
    kokoro = "kokoro"
    kitten = "kitten"


class VoiceStatus(str, Enum):
    """Where a profile is in the cloning step (see services/voice_service.py)."""

    not_needed = "not_needed"   # preset-voice engine: nothing to extract
    pending = "pending"         # queued behind whatever the worker is doing
    preparing = "preparing"
    ready = "ready"
    failed = "failed"


class GenerationStatus(str, Enum):
    queued = "queued"
    processing = "processing"
    completed = "completed"
    failed = "failed"


AudioFormat = Literal["wav", "mp3", "ogg", "flac"]
GenerationKind = Literal["speech", "music", "sfx"]


# --------------------------------------------------------------------------
# Profiles
# --------------------------------------------------------------------------


class ProfileCreate(BaseModel):
    """Non-file fields of a profile creation request.

    The reference sample (qwen) arrives as multipart form data, so the route
    assembles this itself rather than binding it as a JSON body.
    """

    name: str = Field(min_length=1, max_length=200)
    engine: Engine
    language: str = Field(default="en", max_length=16)
    preset_voice: str | None = None
    sample_text: str | None = None


class ProfileOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    engine: Engine
    language: str
    sample_path: str | None
    sample_text: str | None
    preset_voice: str | None
    created_at: dt.datetime

    # The cloning step.
    voice_status: VoiceStatus
    voice_path: str | None = None
    voice_mode: str | None = None      # "icl" | "x-vector"
    voice_model_id: str | None = None
    voice_error: str | None = None
    voice_prepared_at: dt.datetime | None = None


# --------------------------------------------------------------------------
# Generation
# --------------------------------------------------------------------------


class GenerateRequest(BaseModel):
    profile_id: str
    text: str = Field(min_length=1)
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    # The engines emit WAV; anything else is an ffmpeg transcode of it, done
    # as part of the job so the history holds the format that was asked for.
    output_format: AudioFormat = "wav"
    # KittenTTS 2 options, kept in the generation's `params`. Other engines
    # have no such knobs and ignore them.
    preset: Literal["stable", "expressive"] | None = None
    seed: int | None = Field(default=None, ge=0, le=2**31 - 1)
    # A catalog entry of the profile's engine (Qwen 0.6B / 1.7B, Kitten packed /
    # small). Omitted: the one the engine has active.
    model_id: str | None = Field(default=None, max_length=64)
    # Add the missing high frequencies after synthesis and save at 48 kHz.
    enhance: bool = False


AudioKind = Literal["music", "sfx"]

# The longest effect MOSS can make; the music ceiling is ACE-Step's "up to 10
# minutes". Per-machine limits (a 6 GB card gets 30 s of music) are enforced by
# the service, which knows the hardware.
SFX_MAX_SECONDS = 30.0
MUSIC_MAX_SECONDS = 600.0
MUSIC_MIN_SECONDS = 10.0
MUSIC_STYLE_MAX_CHARS = 512
MUSIC_LYRICS_MAX_CHARS = 4096


AudioEditMode = Literal["variation", "extend", "replace"]
# The longest source an edit accepts is the engine's own limit; these bound the
# knobs that have a meaning of their own.
EDIT_MIN_STRENGTH = 0.05


class AudioEdit(BaseModel):
    """Start from an existing clip instead of from silence (Phase 10).

    - `variation`: a new take that stays close to the source. `strength` is how
      far it may move: 1 ignores the source, small values keep it nearly intact.
    - `extend`: keep the whole source and continue it. `duration_seconds` of the
      request is the length of the result, so it must be longer than the source.
    - `replace`: regenerate the part between `start_seconds` and `end_seconds`
      and keep the rest.
    """

    mode: AudioEditMode
    generation_id: str | None = None
    asset_id: str | None = None
    strength: float = Field(default=0.5, ge=EDIT_MIN_STRENGTH, le=1.0)
    start_seconds: float | None = Field(default=None, ge=0)
    end_seconds: float | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def _check(self) -> "AudioEdit":
        if bool(self.generation_id) == bool(self.asset_id):
            raise ValueError("name the clip to start from: provide exactly one of generation_id or asset_id")
        if self.mode == "replace":
            if self.start_seconds is None or self.end_seconds is None:
                raise ValueError("say which part to replace: start_seconds and end_seconds")
            if self.end_seconds <= self.start_seconds:
                raise ValueError("the end of the part to replace must come after its start")
        elif self.start_seconds is not None or self.end_seconds is not None:
            raise ValueError("start_seconds and end_seconds only apply to replacing a part")
        return self


class AudioGenerateRequest(BaseModel):
    """`POST /api/generations/audio` — a music or sound-effect job (§5.3)."""

    kind: AudioKind
    # Defaults to the kind's default engine; must be installed.
    engine: str | None = Field(default=None, max_length=32, pattern=r"^[a-z0-9_]+$")
    prompt: str = Field(min_length=1, max_length=4000)
    # A catalog entry (acestep-1.5-sft, sa3-medium-music…). It names its engine,
    # so `engine` may be left out; given both, they must agree. Omitted: the
    # engine's active model.
    model_id: str | None = Field(default=None, max_length=64)
    duration_seconds: float = Field(gt=0, le=MUSIC_MAX_SECONDS)
    lyrics: str | None = Field(default=None, max_length=8000)   # music only
    seed: int | None = Field(default=None, ge=0, le=2**31 - 1)
    steps: int | None = Field(default=None, ge=1, le=200)
    guidance: float | None = Field(default=None, ge=0, le=50)
    takes: int = Field(default=1, ge=1, le=4)                    # sfx only
    output_format: AudioFormat = "wav"
    # Start from a clip (variation / extend / replace a part); needs an engine
    # that can edit. `duration_seconds` is then the result's length.
    edit: AudioEdit | None = None

    @field_validator("prompt")
    @classmethod
    def _prompt_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("describe the sound you want")
        return value

    @field_validator("lyrics")
    @classmethod
    def _blank_lyrics_mean_instrumental(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    @model_validator(mode="after")
    def _kind_rules(self) -> "AudioGenerateRequest":
        if self.kind == "sfx":
            if self.duration_seconds > SFX_MAX_SECONDS:
                raise ValueError(f"a sound effect can be at most {SFX_MAX_SECONDS:.0f} seconds")
            if self.lyrics:
                raise ValueError("lyrics only apply to music")
        else:
            if self.takes > 1:
                raise ValueError("several takes are only available for sound effects")
            # The engine's documented ranges (acestep/inference.py). An edit
            # takes its length from the clip, so the minimum is not its business.
            if self.edit is None and self.duration_seconds < MUSIC_MIN_SECONDS:
                raise ValueError(f"a song must be at least {MUSIC_MIN_SECONDS:.0f} seconds")
            if len(self.prompt) > MUSIC_STYLE_MAX_CHARS:
                raise ValueError(
                    f"describe the style in {MUSIC_STYLE_MAX_CHARS} characters or fewer; "
                    "the lyrics go in their own box"
                )
            if self.lyrics and len(self.lyrics) > MUSIC_LYRICS_MAX_CHARS:
                raise ValueError(f"lyrics can be at most {MUSIC_LYRICS_MAX_CHARS} characters")
        return self


class AudioModelOut(BaseModel):
    """One checkpoint of an engine, with what a job on *it* gets on this machine.

    The engine's own fields describe its active model; these describe each model,
    because limits and defaults differ (Stable Audio 3 Medium makes longer clips
    than Small; ACE-Step base wants 50 steps, turbo 8).
    """

    id: str
    title: str
    variant: str | None = None
    summary: str = ""
    default: bool = False               # the engine's default entry
    active: bool = False                # what the engine loads when nothing is named
    downloaded: bool = False
    unavailable_reason: str | None = None   # this machine can't run it (needs a newer GPU)
    max_duration_seconds: float | None = None
    default_steps: int | None = None
    default_guidance: float | None = None
    download_estimate_bytes: int | None = None
    license_tier: Literal["open", "conditional", "noncommercial"] = "open"
    license_name: str | None = None
    license_url: str | None = None
    gated: bool = False
    # installed + weights + this machine can run it: a job naming it is accepted now.
    ready: bool = False


class AudioEngineOut(BaseModel):
    """One music / SFX engine and what this machine can do with it (§5.3)."""

    name: str
    kind: AudioKind
    label: str
    default: bool                       # the engine its kind uses when none is named
    installed: bool                     # the engine's Python packages import
    supported: bool                     # this hardware can run it
    unsupported_reason: str | None = None
    warning: str | None = None          # runs, with a caveat worth showing
    max_duration_seconds: float | None = None   # longest clip on this hardware
    # What a request without steps / guidance gets, so the form can show it.
    default_steps: int | None = None
    default_guidance: float | None = None
    loaded: bool = False
    device: str | None = None
    # The checkpoint it would load, and whether it is on disk.
    model_id: str | None = None
    model_title: str | None = None
    model_downloaded: bool = False
    download_estimate_bytes: int | None = None
    license_tier: Literal["open", "conditional", "noncommercial"] = "open"
    license_name: str | None = None
    license_url: str | None = None
    gated: bool = False
    # Whether the engine can sing lyrics (music engines only; false for sfx).
    lyrics: bool = True
    # Whether it can start from an existing clip (variation / extend / replace).
    editing: bool = False
    # installed + weights + supported: a generation would be accepted right now.
    ready: bool = False
    # Every checkpoint of the engine, the active one included, default first.
    models: list[AudioModelOut] = Field(default_factory=list)


class GenerationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    profile_id: str | None
    # What was made and by which engine. Speech rows predate these columns and
    # read back as kind="speech" with the engine resolved from the profile.
    kind: GenerationKind = "speech"
    engine: str | None = None
    params: dict[str, Any] | None = None
    text: str
    status: GenerationStatus
    audio_path: str | None
    format: str | None = None       # derived from audio_path's extension
    duration_seconds: float | None
    error: str | None
    device: str | None
    warning: str | None
    created_at: dt.datetime
    completed_at: dt.datetime | None
    favorite: bool = False

    @field_validator("params", mode="before")
    @classmethod
    def _parse_params(cls, value: Any) -> Any:
        # Stored as JSON text so the column never needs a migration when a new
        # engine adds an option.
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except ValueError:
                return None
            return parsed if isinstance(parsed, dict) else None
        return value


class GenerationUpdate(BaseModel):
    """What a Library user may change on a finished generation."""

    favorite: bool


# --------------------------------------------------------------------------
# Editing
# --------------------------------------------------------------------------


class AssetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    kind: str
    path: str
    duration_seconds: float | None
    format: str
    size_bytes: int | None
    created_at: dt.datetime


class TrimRequest(BaseModel):
    """Cut a source clip to [start, end] seconds (FR7)."""

    generation_id: str | None = None
    asset_id: str | None = None
    start: float = Field(default=0.0, ge=0.0)
    end: float | None = Field(default=None, gt=0.0)
    output_format: AudioFormat = "wav"
    name: str | None = None

    @model_validator(mode="after")
    def _check(self) -> "TrimRequest":
        if bool(self.generation_id) == bool(self.asset_id):
            raise ValueError("provide exactly one of generation_id or asset_id")
        if self.end is not None and self.end <= self.start:
            raise ValueError("end must be greater than start")
        return self


class SegmentRef(BaseModel):
    """One item in an assembly: either a generation or a stored asset."""

    generation_id: str | None = None
    asset_id: str | None = None

    @model_validator(mode="after")
    def _check(self) -> "SegmentRef":
        if bool(self.generation_id) == bool(self.asset_id):
            raise ValueError("provide exactly one of generation_id or asset_id")
        return self


class AssembleRequest(BaseModel):
    """intro? + segments + outro?, with crossfade between neighbours (FR8)."""

    intro_asset_id: str | None = None
    outro_asset_id: str | None = None
    segments: list[SegmentRef] = Field(min_length=1)
    crossfade_ms: int = Field(default=0, ge=0, le=config.MAX_CROSSFADE_MS)
    output_format: AudioFormat = "mp3"
    name: str | None = None


class ConvertRequest(BaseModel):
    """Export any clip to another container/codec (FR9)."""

    generation_id: str | None = None
    asset_id: str | None = None
    output_format: AudioFormat
    name: str | None = None

    @model_validator(mode="after")
    def _check(self) -> "ConvertRequest":
        if bool(self.generation_id) == bool(self.asset_id):
            raise ValueError("provide exactly one of generation_id or asset_id")
        return self


# --------------------------------------------------------------------------
# Timeline editor — multitrack projects (the Edit page)
# --------------------------------------------------------------------------


class EffectInstance(BaseModel):
    """One entry in a clip/track/master effects chain.

    `type` must be a key in `effects.REGISTRY`; `params` are validated against
    that effect's param specs when the project is rendered.
    """

    id: str
    type: str
    params: dict[str, float | int | str | bool] = Field(default_factory=dict)
    enabled: bool = True


class SourceRef(BaseModel):
    """Same shape as `SegmentRef` — a generation or a stored asset."""

    generation_id: str | None = None
    asset_id: str | None = None

    @model_validator(mode="after")
    def _check(self) -> "SourceRef":
        if bool(self.generation_id) == bool(self.asset_id):
            raise ValueError("provide exactly one of generation_id or asset_id")
        return self


class TimelineClip(BaseModel):
    id: str
    track_id: str
    source: SourceRef
    start: float = Field(ge=0.0)          # position on the timeline, seconds
    in_point: float = Field(default=0.0, ge=0.0)   # offset into the source
    out_point: float | None = None                 # None = to the end of the source
    gain_db: float = Field(default=0.0, ge=-60.0, le=24.0)
    fade_in: float = Field(default=0.0, ge=0.0)
    fade_out: float = Field(default=0.0, ge=0.0)
    effects: list[EffectInstance] = Field(default_factory=list)
    muted: bool = False

    @model_validator(mode="after")
    def _check(self) -> "TimelineClip":
        if self.out_point is not None and self.out_point <= self.in_point:
            raise ValueError("out_point must be greater than in_point")
        return self


class DuckSettings(BaseModel):
    """Voice-triggered ducking: this track's level dips while a key track plays."""

    enabled: bool = False
    against_track_ids: list[str] = Field(default_factory=list)
    amount_db: float = Field(default=-12.0, le=0.0, ge=-40.0)
    attack_ms: float = Field(default=20.0, ge=1.0, le=2000.0)
    release_ms: float = Field(default=250.0, ge=1.0, le=4000.0)


class TrackKind(str, Enum):
    voice = "voice"
    music = "music"
    sfx = "sfx"
    other = "other"


class Track(BaseModel):
    # Used verbatim inside ffmpeg filter-graph labels, so no graph syntax chars.
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    name: str = "Track"
    kind: TrackKind = TrackKind.other
    gain_db: float = Field(default=0.0, ge=-60.0, le=24.0)
    pan: float = Field(default=0.0, ge=-1.0, le=1.0)
    mute: bool = False
    solo: bool = False
    effects: list[EffectInstance] = Field(default_factory=list)
    duck: DuckSettings = Field(default_factory=DuckSettings)


class IntroOutroSlot(BaseModel):
    asset_id: str | None = None
    crossfade_ms: int = Field(default=0, ge=0, le=config.MAX_CROSSFADE_MS)
    gain_db: float = Field(default=0.0, ge=-60.0, le=24.0)


class LoudnessSettings(BaseModel):
    enabled: bool = False
    target_lufs: float = Field(default=-16.0, ge=-40.0, le=-5.0)
    true_peak: float = Field(default=-1.5, ge=-9.0, le=0.0)


class MasterBus(BaseModel):
    effects: list[EffectInstance] = Field(default_factory=list)
    loudness: LoudnessSettings = Field(default_factory=LoudnessSettings)


class ExportSettings(BaseModel):
    output_format: AudioFormat = "mp3"
    sample_rate: int = Field(default=44100, ge=8000, le=192000)
    channels: int = Field(default=2, ge=1, le=2)


class Marker(BaseModel):
    """A named point on the timeline — navigation only, has no audio effect."""

    id: str
    time: float = Field(ge=0.0)
    label: str = ""
    color: str | None = None


class ProjectData(BaseModel):
    """The whole timeline — the only source of truth for the editor."""

    schema_version: int = 1
    tracks: list[Track] = Field(default_factory=list)
    clips: list[TimelineClip] = Field(default_factory=list)
    intro: IntroOutroSlot = Field(default_factory=IntroOutroSlot)
    outro: IntroOutroSlot = Field(default_factory=IntroOutroSlot)
    master: MasterBus = Field(default_factory=MasterBus)
    export: ExportSettings = Field(default_factory=ExportSettings)
    markers: list[Marker] = Field(default_factory=list)


class ProjectIn(BaseModel):
    name: str = Field(default="Untitled project", min_length=1, max_length=200)
    data: ProjectData = Field(default_factory=ProjectData)


class ProjectOut(BaseModel):
    id: str
    name: str
    data: ProjectData
    duration_seconds: float | None
    created_at: dt.datetime
    updated_at: dt.datetime


class ProjectSummary(BaseModel):
    """Lightweight row for the project picker — no timeline payload."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    duration_seconds: float | None
    created_at: dt.datetime
    updated_at: dt.datetime


class EffectParamSpec(BaseModel):
    key: str
    label: str
    kind: Literal["float", "int", "bool", "choice"]
    default: float | int | str | bool
    min: float | None = None
    max: float | None = None
    step: float | None = None
    unit: str | None = None
    choices: list[str] | None = None


class EffectSpecOut(BaseModel):
    type: str
    label: str
    category: str
    preview: Literal["webaudio", "render"]
    params: list[EffectParamSpec]


class RenderJobOut(BaseModel):
    id: str
    state: Literal["queued", "measuring", "rendering", "completed", "failed", "cancelled"]
    progress: float = 0.0  # 0..1, best-effort from ffmpeg -progress
    asset: AssetOut | None = None
    error: str | None = None


class RenderRequest(BaseModel):
    name: str | None = None
    # The editor sends its live document so an export never races the
    # debounced autosave; omitted, the last saved version is rendered.
    data: ProjectData | None = None


class PreviewRequest(BaseModel):
    """Render one clip's effect chain (or the master bus) for auditioning."""

    clip_id: str | None = None
    data: ProjectData


class BounceRequest(BaseModel):
    """Render a clip's effect chain (optionally a sub-range of it) down to a
    new, reusable `clip` asset — the source clip is untouched (FR10)."""

    clip_id: str
    data: ProjectData
    start: float | None = Field(default=None, ge=0.0)
    end: float | None = Field(default=None, gt=0.0)
    name: str | None = None
    output_format: AudioFormat = "wav"

    @model_validator(mode="after")
    def _check(self) -> "BounceRequest":
        if self.start is not None and self.end is not None and self.end <= self.start:
            raise ValueError("end must be greater than start")
        return self


class SilenceDetectRequest(BaseModel):
    generation_id: str | None = None
    asset_id: str | None = None
    noise_db: float = Field(default=-30.0, le=0.0, ge=-90.0)
    min_duration: float = Field(default=0.5, ge=0.05, le=30.0)

    @model_validator(mode="after")
    def _check(self) -> "SilenceDetectRequest":
        if bool(self.generation_id) == bool(self.asset_id):
            raise ValueError("provide exactly one of generation_id or asset_id")
        return self


class SilenceRegion(BaseModel):
    start: float
    end: float


class SilenceReport(BaseModel):
    regions: list[SilenceRegion]


class LoudnessRequest(BaseModel):
    generation_id: str | None = None
    asset_id: str | None = None

    @model_validator(mode="after")
    def _check(self) -> "LoudnessRequest":
        if bool(self.generation_id) == bool(self.asset_id):
            raise ValueError("provide exactly one of generation_id or asset_id")
        return self


class LoudnessReport(BaseModel):
    integrated_lufs: float | None
    true_peak_db: float | None
    loudness_range: float | None
    threshold_db: float | None = None


# --------------------------------------------------------------------------
# Models
# --------------------------------------------------------------------------


class DownloadJobOut(BaseModel):
    """Progress of an in-flight download, polled by the Models page."""

    state: Literal["queued", "downloading", "completed", "failed", "cancelled"]
    downloaded_bytes: int
    total_bytes: int
    error: str | None = None


class ModelOut(BaseModel):
    """One catalog entry plus its state on this machine (FR14)."""

    id: str
    repo_id: str
    title: str
    category: str
    engine: str                     # backends/ registry name (speech, music or sfx engine)
    summary: str
    notes: list[str]
    languages: list[str]
    clones_voices: bool
    needs_gpu: bool
    downloaded: bool
    size_bytes: int | None          # measured on disk; null until downloaded
    download_estimate_bytes: int    # published size, for the progress bar
    active: bool                    # the checkpoint its engine loads
    engine_available: bool          # engine's Python deps are installed
    path: str | None
    job: DownloadJobOut | None = None
    # Added for music / SFX / Kitten; every one has a default so the page keeps
    # working against entries that don't set them.
    variant: str | None = None          # tells entries sharing one repo apart
    shared_with: list[str] = Field(default_factory=list)  # ids in the same repo
    optional_engine: bool = False       # engine packages are installed on demand
    license_tier: Literal["open", "conditional", "noncommercial"] = "open"
    license_name: str | None = None
    license_url: str | None = None
    gated: bool = False                 # download needs a Hugging Face token
    # Set when this machine can't run the entry (it needs a newer GPU); the page
    # explains it and offers neither Download nor Use.
    unavailable_reason: str | None = None


class ModelCategoryOut(BaseModel):
    id: str
    label: str


class ModelsOut(BaseModel):
    models_dir: str
    models_dir_exists: bool
    free_bytes: int | None
    used_bytes: int
    categories: list[ModelCategoryOut]
    models: list[ModelOut]


class HfTokenRequest(BaseModel):
    """A Hugging Face access token, for gated downloads. Write-only: never echoed."""

    token: str = Field(min_length=1, max_length=300, repr=False)


class HfTokenStatus(BaseModel):
    configured: bool
    # "app": pasted here. "huggingface": HF_TOKEN or a huggingface-cli login.
    source: Literal["app", "huggingface"] | None = None


class StorageRequest(BaseModel):
    """Where model weights are kept. Empty path resets to the HF default."""

    path: str = ""


# --------------------------------------------------------------------------
# Health
# --------------------------------------------------------------------------


class EngineStatus(BaseModel):
    name: str
    available: bool
    loaded: bool
    device: str | None = None
    detail: str | None = None
    model: str | None = None          # repo id this engine will load
    model_id: str | None = None       # catalog entry it came from (None: an override)
    model_downloaded: bool = False    # …and whether its weights are on disk
    # Installed on demand (music, SFX): the header must not warn that it is missing.
    optional: bool = False


class HealthOut(BaseModel):
    """Surfaced in the UI so the user isn't staring at a blind spinner (FR13)."""

    status: Literal["ok", "degraded"]
    version: str
    data_dir: str
    ffmpeg: bool
    engines: list[EngineStatus]
    # The transcript being worked on, so a waiting job can say what it waits for.
    transcribing: str | None = None


# --------------------------------------------------------------------------
# Settings
# --------------------------------------------------------------------------


class Preferences(BaseModel):
    """Defaults new work starts from. Persisted in settings.json."""

    default_engine: Engine = Engine.qwen
    default_language: str = Field(default="en", max_length=16)
    default_output_format: AudioFormat = "mp3"
    default_crossfade_ms: int = Field(default=0, ge=0, le=config.MAX_CROSSFADE_MS)
    # Encoder quality for the compressed formats. WAV and FLAC are lossless and
    # have nothing to tune. MP3 is constant bitrate (kbps); OGG is Vorbis VBR
    # quality, 0 (smallest) to 10 (best).
    mp3_bitrate_kbps: int = Field(default=192, ge=64, le=320)
    ogg_quality: int = Field(default=5, ge=0, le=10)
    # Where the Generate forms start (Phase 11). Each is only a starting value:
    # the form can change it per job, and the engine's own limit still applies
    # (a default of 5 minutes is clamped to what the chosen model makes here).
    default_music_seconds: int = Field(default=30, ge=MUSIC_MIN_SECONDS, le=MUSIC_MAX_SECONDS)
    default_music_vocals: Literal["instrumental", "vocals"] = "instrumental"
    default_sfx_seconds: float = Field(default=3.0, ge=1.0, le=SFX_MAX_SECONDS)
    default_sfx_takes: int = Field(default=1, ge=1, le=4)
    default_kitten_style: Literal["stable", "expressive"] = "stable"
    # Minutes without a job before loaded models are unloaded to free the GPU;
    # 0 keeps them loaded. `VOICECRAFT_IDLE_UNLOAD_SECONDS`, when set, wins.
    idle_unload_minutes: int = Field(default=10, ge=0, le=240)
    # Whether a transcript keeps its audio (for playback and "transcribe again").
    keep_transcript_audio: bool = True
    # Dictating into other applications with a global hotkey (Phase 3). The
    # desktop shell reads these from settings.json before any page loads, so
    # they have to stay plain values. Off until the user turns it on.
    dictation_enabled: bool = False
    # "Ctrl+Shift+Space": modifiers and one main key, joined by "+".
    dictation_hotkey: str = Field(default="Ctrl+Shift+Space", max_length=64, pattern=r"^[A-Za-z0-9+ ]+$")
    dictation_mode: Literal["hold", "toggle"] = "hold"
    dictation_insert: Literal["type", "paste"] = "type"
    # Keep each dictation as a transcript. By default nothing is kept.
    dictation_keep: bool = False


class DirectoryInfo(BaseModel):
    key: str
    label: str
    path: str
    files: int
    bytes: int


class ToolInfo(BaseModel):
    available: bool
    ffmpeg_path: str
    ffprobe_path: str


class SettingsOut(BaseModel):
    data_dir: str
    db_path: str
    db_bytes: int
    settings_path: str
    host: str
    port: int
    directories: list[DirectoryInfo]
    free_bytes: int | None = None
    ffmpeg: ToolInfo
    gpu: dict
    engines_loaded: list[str]
    preferences: Preferences


class ResourcesOut(BaseModel):
    """Live machine load for the sidebar's resource panel. Every figure is
    optional: psutil may be missing and not every GPU reports memory."""

    ram_used_bytes: int | None = None
    ram_total_bytes: int | None = None
    cpu_percent: float | None = None
    cpu_cores: int | None = None
    cpu_vendor: str | None = None
    gpu_name: str | None = None
    gpu_backend: str | None = None  # "CUDA" | "Metal" | None
    gpu_mem_used_bytes: int | None = None
    gpu_mem_total_bytes: int | None = None


class CleanupResult(BaseModel):
    files_removed: int
    bytes_freed: int


# --------------------------------------------------------------------------
# Transcripts
# --------------------------------------------------------------------------


TranscriptStatus = Literal[
    "recording", "queued", "processing", "completed", "failed", "cancelled"
]


class TranscriptSegmentOut(BaseModel):
    id: int
    channel: str | None
    start: float
    end: float
    text: str
    # [start, end, word]; null once the line was edited.
    words: list[tuple[float, float, str]] | None
    edited: bool


class TranscriptSummary(BaseModel):
    id: str
    title: str
    source: str
    status: TranscriptStatus
    language: str | None
    duration_seconds: float | None
    created_at: dt.datetime
    updated_at: dt.datetime
    error: str | None
    progress: float | None          # 0..1 while processing
    snippet: str | None = None
    live: bool = False              # a recording that is being read right now


class PartialLine(BaseModel):
    """A sentence still being spoken. It may change until it is a line."""

    channel: str | None             # me | others, or null for a single channel
    text: str


class TranscriptOut(TranscriptSummary):
    model_id: str | None
    warning: str | None
    audio_path: str | None
    edited: bool                    # any line was changed by hand
    segments: list[TranscriptSegmentOut]
    partials: list[PartialLine] = []  # one per channel being spoken on


class LiveStart(BaseModel):
    """Follow a recording the desktop shell is writing."""

    recording_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    title: str | None = Field(default=None, max_length=200)


class DictationStart(BaseModel):
    """A hotkey dictation: the shell is recording, the backend turns it into text."""

    recording_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class DictationResult(BaseModel):
    text: str
    complete: bool = True           # false: the engine broke off before the end


class TranscriptRename(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class SegmentEdit(BaseModel):
    text: str = Field(max_length=10_000)


class ReplaceRequest(BaseModel):
    find: str = Field(min_length=1, max_length=200)
    replace: str = Field(default="", max_length=200)
    match_case: bool = False


class ReplaceResult(BaseModel):
    replaced: int
    transcript: TranscriptOut


class VoiceSampleRequest(BaseModel):
    """Cut a stretch of one speaker out of a transcript's audio."""

    channel: Literal["me", "others"] | None = None
    start: float = Field(ge=0)
    end: float = Field(gt=0)


class SnippetOut(BaseModel):
    """The text of a short clip, which is read in the background."""

    id: str
    status: Literal["queued", "processing", "completed", "failed"]
    text: str | None
    language: str | None
    error: str | None


class ExportedFile(BaseModel):
    path: str


class TranscriptionEngineOut(BaseModel):
    name: str
    label: str
    installed: bool
    supported: bool
    unsupported_reason: str | None
    model_id: str
    model_title: str
    model_downloaded: bool
    download_estimate_bytes: int
    license_name: str
    gated: bool
    loaded: bool
    device: str | None
    ready: bool
