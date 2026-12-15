"""Live recordings: read the file the desktop shell is writing and turn it into text.

The shell records `recordings/<id>/mic.pcm` and/or `system.pcm` (mono 16-bit at
each device's rate) beside a `meta.json` whose state turns from "recording" to
"stopped". One thread per recording follows the files, cuts each into utterances
and transcribes them with Parakeet. With both channels the lines are labelled
"me" (the microphone) and "others" (what the computer plays); the shell pads the
silence of the loopback, so both files start together and the lines of the two
channels share one clock. Nothing is kept only here: after a backend restart the
thread starts again where the last saved line of each channel ends, so no audio is
lost.

A transcript stays in status "recording" until its audio is complete and dealt
with: converted to FLAC, then "completed" (or "queued" for Whisper, when it was
recorded without live text).
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import re
import shutil
import threading
import time
from contextlib import nullcontext
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

import catalog
import config
from backends import get_backend
from database.models import Transcript, TranscriptSegment
from database.session import session_scope
from services import generation_service, model_service, transcribe_service
from services.transcribe_service import NotReady, TranscribeError
from utils import audio
from utils.segmenter import RATE, Segmenter, SileroStream

log = logging.getLogger(__name__)

ENGINE = "parakeet"
PCM = "mic.pcm"  # a dictation is always the microphone alone
META = "meta.json"
# Who a channel is, when a recording has two.
LABELS = {"mic": "me", "system": "others"}
# What the shell makes: a UUID without dashes. Nothing else is turned into a path.
RECORDING_ID = re.compile(r"[0-9a-f]{32}")

IDLE_WAIT = 0.1
PARTIAL_EVERY = 1.0
DICTATION_WAIT = 120.0   # most the last sentence of a dictation is waited for
EARLY_AFTER_CHUNKS = 6   # about 0.2 s of silence: start on the line already
READ_SECONDS = 1.0       # how much of the file one step takes at most
BEHIND_SECONDS = 2.0     # further behind than this, no greyed text

_lock = threading.Lock()
_sessions: dict[str, "_Session"] = {}


# --------------------------------------------------------------------------
# What the rest of the app asks
# --------------------------------------------------------------------------


def engine_status() -> dict:
    """Like `transcribe_service.engine_status`, for live text."""
    backend = get_backend(ENGINE)
    spec = catalog.active_model(ENGINE)
    installed = backend.available()
    downloaded = model_service.spec_downloaded(spec)
    return {
        "name": ENGINE,
        "label": "Parakeet",
        "installed": installed,
        "supported": True,
        "unsupported_reason": None,
        "model_id": spec.id,
        "model_title": spec.title,
        "model_downloaded": downloaded,
        "download_estimate_bytes": spec.download_estimate_bytes,
        "license_name": spec.license_name,
        "gated": spec.gated,
        "loaded": backend.is_loaded(),
        "device": backend.device(),
        "ready": installed and downloaded,
    }


def is_live(transcript_id: str) -> bool:
    """A thread is reading this recording."""
    session = _sessions.get(transcript_id)
    return session is not None and session.thread.is_alive()


def partials_of(transcript_id: str) -> list[tuple[str | None, str]]:
    """The sentences being spoken, which may still change: (who, text) per channel."""
    session = _sessions.get(transcript_id)
    return session.partials() if session else []


def progress_of(transcript_id: str) -> float | None:
    """How much of a stopped recording has been gone through."""
    session = _sessions.get(transcript_id)
    return session.progress if session else None


def start(session: Session, recording_id: str, title: str | None) -> Transcript:
    """Follow a recording. Safe to call again: it is how a restarted backend is
    told to carry on."""
    if not RECORDING_ID.fullmatch(recording_id):
        raise TranscribeError("not a recording id")
    row = session.get(Transcript, recording_id)
    if row is None:
        folder = transcribe_service.folder(recording_id)
        if not _audio_files(folder, _read_meta(folder)):
            raise TranscribeError("That recording was not found.")
        row = _new_row(session, recording_id, title)
    if row.status == "recording":
        _ensure_session(recording_id)
    return row


def finish(session: Session, row: Transcript) -> Transcript:
    """No more audio is coming. Also how an interrupted recording is recovered."""
    if row.status != "recording":
        return row
    folder = transcribe_service.folder(row.id)
    if not _audio_files(folder, _read_meta(folder)):
        row.status, row.error = "failed", "The audio of this recording is missing."
        session.commit()
        return row
    _ensure_session(row.id, finishing=True)
    return row


# --------------------------------------------------------------------------
# Dictation into other applications (plans/transcribe.md §4.8)
# --------------------------------------------------------------------------
#
# The shell records exactly as for a note, but marks the recording as a
# dictation. Finished sentences are transcribed while the key is held; `finish`
# then only waits for the last one. Without "keep dictations" nothing reaches
# the database and the audio is deleted as soon as the text is handed over.


def dictation_keep() -> bool:
    return bool(config.preference("dictation_keep", False))


def warm() -> None:
    """Load Parakeet now, so the first dictation doesn't wait for it. Quietly
    does nothing if the engine isn't there yet."""
    try:
        if engine_status()["ready"]:
            get_backend(ENGINE).load()
    except Exception:  # noqa: BLE001 - the first press loads it instead
        log.warning("could not preload %s", ENGINE, exc_info=True)


def start_dictation(recording_id: str) -> None:
    """Follow a dictation the shell has just begun. Safe to repeat."""
    if not RECORDING_ID.fullmatch(recording_id):
        raise TranscribeError("not a recording id")
    if not engine_status()["ready"]:
        raise NotReady("Dictation needs the Parakeet model. Get it from the Models page.")
    folder = transcribe_service.folder(recording_id)
    meta = _read_meta(folder)
    if meta is None or not meta.get("dictation") or not (folder / PCM).is_file():
        raise TranscribeError("That recording was not found.")
    keep = dictation_keep()
    if keep:
        with session_scope() as session:
            if session.get(Transcript, recording_id) is None:
                title = "Dictation " + dt.datetime.now().strftime("%H:%M")
                _new_row(session, recording_id, title)
    _ensure_session(recording_id, dictation=True, keep=keep)


def finish_dictation(recording_id: str) -> tuple[str, bool]:
    """No more audio is coming: wait for the last sentence and return the text, and
    whether all of it is there. If the engine broke on the way, the sentences heard
    until then are still worth having; only with none is it an error."""
    with _lock:
        session = _sessions.get(recording_id)
    if session is None or not session.dictation:
        raise TranscribeError("That dictation is not running.")
    behind = session.behind
    asked = time.monotonic()
    session.finishing.set()
    session.transcribed.wait(DICTATION_WAIT)
    error = session.error
    if not session.transcribed.is_set():
        error = "The last words took too long to transcribe."
    log.info(
        "dictation %s: %d sentences; %.1fs of audio waiting when the key came up, %.1fs to finish",
        recording_id[:8], len(session.lines), behind, time.monotonic() - asked,
    )
    lines = list(session.lines)
    session.collected = True
    _release(session)
    if error and not lines:
        raise TranscribeError(error)
    return " ".join(lines), error is None


def cancel_dictation(recording_id: str) -> None:
    """Throw a dictation away: the text, the audio and any transcript."""
    if not RECORDING_ID.fullmatch(recording_id):
        raise TranscribeError("not a recording id")
    discard(recording_id)
    with session_scope() as session:
        row = session.get(Transcript, recording_id)
        if row is not None:
            session.delete(row)
    shutil.rmtree(transcribe_service.folder(recording_id), ignore_errors=True)


def discard(transcript_id: str) -> None:
    """Stop reading a recording that is about to be deleted."""
    with _lock:
        session = _sessions.pop(transcript_id, None)
    if session is not None:
        session.abort.set()
        session.thread.join(timeout=30)


def adopt_recordings() -> int:
    """At start-up: give recordings the backend never heard of a transcript, and
    finish those that were stopped properly. One that was cut off stays as it is;
    the UI offers to recover it (or the shell is still recording it)."""
    root = config.RECORDINGS_DIR
    adopted = 0
    for folder in root.iterdir() if root.is_dir() else ():
        if not RECORDING_ID.fullmatch(folder.name):
            continue
        meta = _read_meta(folder)
        if meta is None or not _audio_files(folder, meta):
            continue
        if meta.get("dictation") and not dictation_keep():
            # Left over from a dictation the backend lost. The text is gone with it.
            shutil.rmtree(folder, ignore_errors=True)
            continue
        with session_scope() as session:
            row = session.get(Transcript, folder.name)
            if row is None:
                _new_row(session, folder.name, None)
                adopted += 1
            elif row.status != "recording":
                continue
        if meta.get("state") == "stopped":
            _ensure_session(folder.name, finishing=True)
    return adopted


def shutdown() -> None:
    """Stop reading; the recordings stay unfinished and are picked up next time."""
    with _lock:
        sessions = list(_sessions.values())
        _sessions.clear()
    for session in sessions:
        session.abort.set()
    for session in sessions:
        session.thread.join(timeout=5)


# --------------------------------------------------------------------------


def _new_row(session: Session, recording_id: str, title: str | None) -> Transcript:
    folder = transcribe_service.folder(recording_id)
    meta = _read_meta(folder) or {}
    started = meta.get("started_at")
    source = meta.get("source")
    paths = {path.name: str(path) for path in _audio_files(folder, meta)}
    row = Transcript(
        id=recording_id,
        title=transcribe_service.clean_title(title or ""),
        source=source if source in ("mic", "system", "both") else "mic",
        status="recording",
        mic_path=paths.get("mic.pcm"),
        system_path=paths.get("system.pcm"),
    )
    if isinstance(started, (int, float)) and started > 0:
        row.created_at = dt.datetime.fromtimestamp(started / 1000, dt.timezone.utc)
    session.add(row)
    session.commit()
    session.refresh(row)
    return row


def _ensure_session(
    recording_id: str, finishing: bool = False, dictation: bool = False, keep: bool = False
) -> None:
    with _lock:
        session = _sessions.get(recording_id)
        if session is None or not session.thread.is_alive():
            session = _sessions[recording_id] = _Session(recording_id, dictation, keep)
            if finishing:
                session.finishing.set()
            session.thread.start()
        elif finishing:
            session.finishing.set()


def _release(session: "_Session") -> None:
    """Forget a session that has nothing left to do or to tell. A dictation's text
    is still to be fetched, so it stays until it was; one that isn't kept goes then."""
    with _lock:
        fetched = session.collected or not session.dictation
        over = fetched and (session.done or (session.dictation and not session.keep))
        if over and _sessions.get(session.id) is session:
            del _sessions[session.id]


def _read_meta(folder: Path) -> dict | None:
    try:
        meta = json.loads((folder / META).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return meta if isinstance(meta, dict) else None


@dataclass(frozen=True)
class _Source:
    """One channel of a recording."""

    key: str  # "mic" or "system": also the stem of its files
    rate: int
    label: str | None  # who speaks on it ("me", "others"); None when it is the only channel

    @property
    def pcm(self) -> str:
        return f"{self.key}.pcm"


def _sources(meta: dict) -> list[_Source]:
    """The channels a recording has, in a fixed order (microphone first)."""
    channels = meta.get("channels")
    found = []
    for key in LABELS:
        info = channels.get(key) if isinstance(channels, dict) else None
        if not isinstance(info, dict):
            continue
        rate = info.get("rate")
        if not isinstance(rate, int) or not 8000 <= rate <= 384000:
            raise TranscribeError("The recording doesn't say its sample rate.")
        found.append((key, rate))
    if not found:
        raise TranscribeError("The recording doesn't list any audio.")
    return [_Source(key, rate, LABELS[key] if len(found) > 1 else None) for key, rate in found]


def _audio_files(folder: Path, meta: dict | None) -> list[Path]:
    """The raw audio files of a recording that exist."""
    try:
        sources = _sources(meta or {})
    except TranscribeError:
        return []
    return [folder / s.pcm for s in sources if (folder / s.pcm).is_file()]


@dataclass
class _Line:
    """What was heard in one utterance."""

    voiced: int
    text: str
    words: list[tuple[float, float, str]]


class _Stream:
    """The reading of one channel: where it stands and what is half-heard."""

    def __init__(self, source: _Source) -> None:
        self.source = source
        self.offset = 0  # bytes of its file consumed
        self.segmenter: Segmenter | None = None
        self.resampler = None
        self.ready: list = []  # utterances waiting to be transcribed
        self.early: _Line | None = None  # the open utterance, transcribed while it falls quiet
        self.early_start = -1
        self.partial: str | None = None
        self.last_partial = 0.0
        self.behind = 0.0  # seconds recorded but not yet read
        self.fraction: float | None = None  # how much of a finished file has been read
        self.complete = False
        self.flushed = False


class _Session:
    def __init__(self, recording_id: str, dictation: bool = False, keep: bool = False) -> None:
        self.id = recording_id
        # A hotkey dictation: its text is handed to the caller, and unless `keep`
        # is set it leaves no trace.
        self.dictation = dictation
        self.keep = keep
        self.lines: list[str] = []
        self.collected = False  # a dictation's text was handed over
        self.done = False  # the thread has finished its work
        self.behind = 0.0  # seconds of audio recorded but not yet read
        self.transcribed = threading.Event()  # every sentence has been heard
        self.folder = transcribe_service.folder(recording_id)
        self.finishing = threading.Event()  # no more audio is coming
        self.abort = threading.Event()
        self.streams: list[_Stream] = []
        self._failed = False  # the engine raised: live text is off for the rest
        self.progress: float | None = None
        self.thread = threading.Thread(target=self._run, name=f"live-{recording_id[:8]}", daemon=True)
        # A problem with live text: the recording goes on, and says so at the end.
        self.error: str | None = None

    def partials(self) -> list[tuple[str | None, str]]:
        return [(s.source.label, s.partial) for s in list(self.streams) if s.partial]

    # --- the thread -----------------------------------------------------

    def _run(self) -> None:
        try:
            meta = _read_meta(self.folder)
            if meta is None:
                raise TranscribeError("The recording's description is missing.")
            sources = _sources(meta)
            live = bool(meta.get("live_text"))
            if live and not engine_status()["ready"]:
                live = False
                self.error = (
                    "Live text needs the Parakeet model. Get it from the Models page, "
                    "then use “Try again”."
                )
            backend = get_backend(ENGINE) if live else None
            with backend.holding() if backend else nullcontext():
                if backend:
                    generation_service.ensure_watcher()
                complete = self._follow(sources, backend)
            self.transcribed.set()  # whoever waits for the last sentence can go on
            if complete and not self.abort.is_set():
                if self.dictation and not self.keep:
                    shutil.rmtree(self.folder, ignore_errors=True)
                else:
                    self._finalize(sources, live)
        except Exception as exc:  # noqa: BLE001 - the row stays "recording"; the UI offers recovery
            log.exception("live recording %s stopped", self.id)
            if self.dictation:
                self.error = self.error or f"{type(exc).__name__}: {exc}"
        finally:
            self.streams = []  # each holds a voice detector and audio
            self.transcribed.set()
            self.done = True
            _release(self)

    def _follow(self, sources: list[_Source], backend) -> bool:
        """Read and transcribe until the recording ends. False if aborted."""
        import numpy as np  # noqa: PLC0415
        import soxr  # noqa: PLC0415

        streams = self.streams = [_Stream(source) for source in sources]
        if backend is not None:
            try:
                backend.load()
                for stream in streams:
                    rate = stream.source.rate
                    resumed = self._resume_point(stream.source)  # seconds already turned into lines
                    stream.offset = int(resumed * rate) * 2
                    stream.segmenter = Segmenter(SileroStream(), start=int(resumed * RATE))
                    stream.resampler = soxr.ResampleStream(rate, RATE, 1, dtype="float32")
            except Exception as exc:  # noqa: BLE001 - keep recording without text
                log.exception("live text could not start for %s", self.id)
                self.error = f"{type(exc).__name__}: {exc}"
                backend = None

        meta_read = 0.0
        ended = False
        turn = 0
        while not self.abort.is_set():
            # Ask whether it has ended before reading: the shell writes all the
            # audio first and says "stopped" after, so nothing can slip between.
            if not ended and (self.finishing.is_set() or time.monotonic() - meta_read > 0.5):
                meta_read = time.monotonic()
                meta = _read_meta(self.folder)
                ended = self.finishing.is_set() or (meta or {}).get("state") == "stopped"

            got_data = False
            # Greyed text is refreshed for one channel per pass, in turn.
            may_refresh = True
            shift = turn % len(streams)
            turn += 1
            for stream in streams[shift:] + streams[:shift]:
                had, refreshed = self._step(stream, backend, ended, may_refresh, np)
                got_data = got_data or had
                may_refresh = may_refresh and not refreshed
                if backend is not None and self._failed:  # live text broke: record on without it
                    backend = None
                    break

            self.behind = max(s.behind for s in streams)
            fractions = [s.fraction for s in streams]
            self.progress = (
                sum(fractions) / len(fractions) if ended and None not in fractions else None
            )
            if all(s.complete for s in streams):
                return True
            if not got_data:
                self.abort.wait(IDLE_WAIT)
        return False

    def _step(self, stream: _Stream, backend, ended: bool, may_refresh: bool, np) -> tuple[bool, bool]:
        """One pass over a channel: read what is new and transcribe what is done.
        Returns (whether there was new audio, whether greyed text was refreshed)."""
        source = stream.source
        data = self._read(source, stream.offset, int(source.rate * READ_SECONDS) * 2)
        stream.offset += len(data)
        size = self._size(source)
        # An empty read can also be a file that is locked for a moment.
        stream.complete = ended and not data and stream.offset >= size // 2 * 2
        stream.behind = max(size - stream.offset, 0) / (source.rate * 2)
        stream.fraction = min(stream.offset / size, 1.0) if ended and size else None
        if backend is None:
            return bool(data), False

        refreshed = False
        try:
            if data:
                samples = np.frombuffer(data, dtype="<i2").astype("float32") / 32768.0
                stream.ready += stream.segmenter.feed(stream.resampler.resample_chunk(samples))
            elif stream.complete and not stream.flushed:
                stream.flushed = True
                tail = stream.resampler.resample_chunk(np.zeros(0, dtype="float32"), last=True)
                stream.ready += stream.segmenter.feed(tail) + stream.segmenter.flush()

            while stream.ready and not self.abort.is_set():
                utterance = stream.ready.pop(0)
                early = stream.early
                heard = (
                    early
                    if early and stream.early_start == utterance.start and early.voiced == utterance.voiced
                    else None
                )
                self._save(stream, utterance, heard or self._hear(backend, utterance))
                stream.partial, stream.early = None, None

            current = stream.segmenter.open
            if stream.complete:
                return bool(data), False
            if current is not None and stream.behind < BEHIND_SECONDS and not ended:
                quiet = stream.segmenter.quiet >= EARLY_AFTER_CHUNKS
                early = stream.early
                done = early and stream.early_start == current.start and early.voiced == current.voiced
                if quiet and not done:
                    stream.early, stream.early_start = self._hear(backend, current), current.start
                    stream.partial = stream.early.text or None
                    stream.last_partial = time.monotonic()
                elif (
                    not quiet
                    and not self.dictation
                    and may_refresh
                    and time.monotonic() - stream.last_partial >= PARTIAL_EVERY
                ):
                    stream.partial = self._hear(backend, current).text or None
                    stream.last_partial = time.monotonic()
                    refreshed = True
            elif current is None:
                stream.partial = None
        except Exception as exc:  # noqa: BLE001 - keep recording without text
            log.exception("live text failed for %s", self.id)
            self.error = f"{type(exc).__name__}: {exc}"
            for other in self.streams:
                other.partial = None
            self._failed = True
        return bool(data), refreshed

    def _read(self, source: _Source, offset: int, limit: int) -> bytes:
        try:
            with (self.folder / source.pcm).open("rb") as handle:
                handle.seek(offset)
                data = handle.read(limit)
        except OSError:
            return b""
        return data[: len(data) // 2 * 2]  # whole samples only

    def _size(self, source: _Source) -> int:
        try:
            return (self.folder / source.pcm).stat().st_size
        except OSError:
            return 0

    def _hear(self, backend, utterance) -> _Line:
        text, words = backend.recognize(utterance.samples())
        return _Line(utterance.voiced, text, words)

    # --- lines ----------------------------------------------------------

    def _resume_point(self, source: _Source) -> float:
        channel = TranscriptSegment.channel
        with session_scope() as session:
            end = session.scalar(
                select(func.max(TranscriptSegment.end)).where(
                    TranscriptSegment.transcript_id == self.id,
                    channel == source.label if source.label else channel.is_(None),
                )
            )
        return float(end or 0.0)

    def _save(self, stream: _Stream, utterance, heard: _Line) -> None:
        if not heard.text:
            return  # a cough, a door: nothing was said
        if self.dictation:
            self.lines.append(heard.text)
            if not self.keep:
                return
        start = utterance.start / RATE
        end = utterance.end / RATE
        words = [
            [round(start + a, 3), round(min(start + b, end), 3), word] for a, b, word in heard.words
        ]
        with session_scope() as session:
            if session.get(Transcript, self.id) is None:
                return
            session.add(
                TranscriptSegment(
                    transcript_id=self.id,
                    channel=stream.source.label,
                    start=round(start, 3),
                    end=round(end, 3),
                    text=heard.text,
                    words=json.dumps(words, ensure_ascii=False) if words else None,
                )
            )

    # --- the end --------------------------------------------------------

    def _finalize(self, sources: list[_Source], live: bool) -> None:
        """Turn the raw audio into FLAC and settle the transcript.

        A recording with two channels keeps each as its own FLAC (Whisper reads
        those, to tell the speakers apart) and a mix of both for playback.
        """
        several = len(sources) > 1
        duration = 0.0
        flacs: dict[str, Path] = {}
        raw: list[Path] = []
        for source in sources:
            pcm = self.folder / source.pcm
            raw.append(pcm)
            size = pcm.stat().st_size // 2 * 2 if pcm.is_file() else 0
            duration = max(duration, size / 2 / source.rate)
            if size:
                target = self.folder / (f"{source.key}.flac" if several else "audio.flac")
                flacs[source.key] = audio.pcm_to_flac(pcm, target, source.rate)
        playback: Path | None = None
        if len(flacs) == 1 and not several:
            playback = next(iter(flacs.values()))
        elif flacs:
            playback = self.folder / "audio.flac"
            _mix(
                [(self.folder / s.pcm, s.rate) for s in sources if s.key in flacs],
                playback,
            )

        with session_scope() as session:
            row = session.get(Transcript, self.id)
            if row is None:
                return
            row.duration_seconds = duration
            row.audio_path = str(playback) if playback else None
            row.mic_path = str(flacs["mic"]) if several and "mic" in flacs else None
            row.system_path = str(flacs["system"]) if several and "system" in flacs else None
            row.updated_at = dt.datetime.now(dt.timezone.utc)
            queue = False
            if self.error:
                row.status, row.error = "failed", self.error
            elif live or not playback:
                row.status = "completed"
                row.model_id = catalog.active_model(ENGINE).id if live else None
                if playback and not transcribe_service.keep_audio():
                    for path in {playback, *flacs.values()}:
                        path.unlink(missing_ok=True)
                    row.audio_path = row.mic_path = row.system_path = None
            else:
                try:
                    transcribe_service.require_ready()
                except NotReady as exc:
                    row.status, row.error = "failed", str(exc)
                else:
                    row.status, queue = "queued", True
        # Only now: until the row is settled, the raw audio is what recovery needs.
        for leftover in (*raw, self.folder / META):
            try:
                leftover.unlink(missing_ok=True)
            except OSError:
                log.warning("could not remove %s", leftover, exc_info=True)
        if queue:
            transcribe_service.queue(self.id)


MIX_SECONDS = 20  # how much of each channel is mixed at a time


def _mix(channels: list[tuple[Path, int]], target: Path) -> None:
    """Add raw 16-bit channels (each at its own rate) into one FLAC at the highest rate.

    Streamed, so an hour-long meeting never sits in memory whole. A channel that
    ends sooner just goes quiet.
    """
    import numpy as np  # noqa: PLC0415
    import soxr  # noqa: PLC0415

    rate = max(r for _, r in channels)
    mixed = target.with_suffix(".mix.pcm")
    try:
        files = [path.open("rb") for path, _ in channels]
        try:
            resamplers = [
                soxr.ResampleStream(r, rate, 1, dtype="float32") if r != rate else None
                for _, r in channels
            ]
            with mixed.open("wb") as out:
                finished = [False] * len(files)
                while not all(finished):
                    parts = []
                    for i, ((_, r), handle) in enumerate(zip(channels, files)):
                        data = b"" if finished[i] else handle.read(r * MIX_SECONDS * 2)
                        data = data[: len(data) // 2 * 2]
                        last = len(data) < r * MIX_SECONDS * 2
                        finished[i] = last
                        block = np.frombuffer(data, dtype="<i2").astype("float32") / 32768.0
                        if resamplers[i] is not None:
                            block = resamplers[i].resample_chunk(block, last=last)
                        parts.append(block)
                    length = max(len(p) for p in parts)
                    total = np.zeros(length, dtype="float32")
                    for block in parts:
                        total[: len(block)] += block
                    out.write((np.clip(total, -1.0, 1.0) * 32767).astype("<i2").tobytes())
        finally:
            for handle in files:
                handle.close()
        audio.pcm_to_flac(mixed, target, rate)
    finally:
        mixed.unlink(missing_ok=True)
