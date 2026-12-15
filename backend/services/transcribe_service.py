"""Transcripts: from a file or clip to editable, searchable, exportable text.

The heavy part runs on the same single worker as generation
(`generation_service.submit`), so Whisper never shares the GPU with another
model: a transcription waits for the job in front of it, and a TTS job queued
meanwhile runs after it.

Each transcript owns a folder `recordings/<id>/` with its own copy of the audio,
so deleting the clip it came from doesn't break it. Folder names are always the
row's own id — never anything a client sent.
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import re
import shutil
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session

import catalog
import config
from backends import get_backend
from database.models import EditAsset, Generation, Transcript, TranscriptSegment
from database.session import session_scope
from services import edit_service, generation_service, model_service
from utils import audio
from utils.paths import is_managed, slugify

log = logging.getLogger(__name__)

ENGINE = "whisper"
ACTIVE_STATUSES = ("queued", "processing")
EXPORT_FORMATS = ("txt", "md", "srt", "vtt", "json")
# What the app's own player can play. Anything else (a video, mostly) has its
# sound extracted after transcription, and the large original is dropped.
PLAYABLE_SUFFIXES = frozenset({".mp3", ".wav", ".flac", ".ogg", ".oga", ".opus", ".m4a", ".aac"})

_INTERRUPTED = "Interrupted — the app closed while this was being transcribed."
_SUFFIX = re.compile(r"\.[a-z0-9]{1,8}")

_lock = threading.Lock()
_cancels: dict[str, threading.Event] = {}
# Transcripts being transcribed again: what they were before. Their lines stay
# until the new ones are complete, so a run that fails or is stopped loses nothing.
_before: dict[str, "_Before"] = {}
_progress: dict[str, float] = {}
_running: str | None = None
_stopping = False


@dataclass(frozen=True)
class _Before:
    """The state a transcript goes back to if its new run doesn't finish."""

    status: str
    error: str | None
    warning: str | None


class TranscribeError(ValueError):
    """The request is wrong (HTTP 400)."""


class NotReady(TranscribeError):
    """The request is fine, but can't be done yet (HTTP 409)."""


# --------------------------------------------------------------------------
# Engine state
# --------------------------------------------------------------------------


def engine_status() -> dict:
    """What the Transcribe and Models pages need to offer install and download."""
    backend = get_backend(ENGINE)
    spec = catalog.active_model(ENGINE)
    installed = backend.available()
    downloaded = model_service.spec_downloaded(spec)
    return {
        "name": ENGINE,
        "label": "Whisper",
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


def require_ready() -> None:
    status = engine_status()
    if not status["installed"]:
        raise NotReady("Transcription is not installed yet. Install it from the Models page.")
    if not status["model_downloaded"]:
        raise NotReady(
            f"{status['model_title']} is not downloaded yet. Get it from the Models page."
        )


def running_id() -> str | None:
    """The transcript being worked on right now, if any."""
    return _running


def progress_of(transcript_id: str) -> float | None:
    return _progress.get(transcript_id)


# --------------------------------------------------------------------------
# Creating
# --------------------------------------------------------------------------


def folder(transcript_id: str) -> Path:
    return config.RECORDINGS_DIR / transcript_id


def _suffix(name: str) -> str:
    suffix = Path(name).suffix.lower()
    return suffix if _SUFFIX.fullmatch(suffix) else ".bin"


def clean_title(value: str) -> str:
    clean = " ".join(value.split())
    return clean[:200] or "Recording"


def create_from_upload(session: Session, filename: str, stream: BinaryIO) -> Transcript:
    """Copy an uploaded file to disk (in chunks, never whole in memory) and queue it."""
    require_ready()
    transcript_id = uuid.uuid4().hex
    directory = folder(transcript_id)
    directory.mkdir(parents=True)
    path = directory / f"source{_suffix(filename)}"
    try:
        with path.open("wb") as target:
            shutil.copyfileobj(stream, target, 1024 * 1024)
        if not path.stat().st_size:
            raise TranscribeError("That file is empty.")
        return _create(session, transcript_id, clean_title(Path(filename).stem), path)
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise


def create_from_clip(
    session: Session, generation_id: str | None, asset_id: str | None
) -> Transcript:
    """Transcribe something the app already has: a generation or an asset."""
    require_ready()
    if generation_id:
        generation = session.get(Generation, generation_id)
        if generation is None or not generation.audio_path:
            raise TranscribeError("That clip has no audio.")
        source, title = Path(generation.audio_path), generation.text
        title = title if len(title) <= 60 else f"{title[:59]}…"
    else:
        asset = session.get(EditAsset, asset_id or "")
        if asset is None:
            raise TranscribeError("That clip was not found.")
        source, title = Path(asset.path), asset.name
    if not is_managed(source) or not source.is_file():
        raise TranscribeError("The audio file of that clip is missing.")

    transcript_id = uuid.uuid4().hex
    directory = folder(transcript_id)
    directory.mkdir(parents=True)
    path = directory / f"source{_suffix(source.name)}"
    try:
        shutil.copyfile(source, path)
        return _create(session, transcript_id, clean_title(title), path)
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise


def _create(session: Session, transcript_id: str, title: str, path: Path) -> Transcript:
    row = Transcript(
        id=transcript_id, title=title, source="file", status="queued", audio_path=str(path)
    )
    session.add(row)
    session.commit()
    session.refresh(row)
    queue(transcript_id)
    return row


def queue(transcript_id: str, before: _Before | None = None) -> None:
    cancel = threading.Event()
    with _lock:
        _cancels[transcript_id] = cancel
        if before:
            _before[transcript_id] = before
    generation_service.submit(_run, transcript_id, cancel, before)


# --------------------------------------------------------------------------
# The job
# --------------------------------------------------------------------------


def _update(transcript_id: str, **fields) -> None:
    with session_scope() as session:
        session.execute(
            update(Transcript).where(Transcript.id == transcript_id).values(**fields)
        )


def inputs_of(row: Transcript) -> list[tuple[str | None, Path]]:
    """The audio to transcribe, as (who, file). A meeting is read channel by
    channel, which is how the lines get their speaker; anything else is one file."""
    if row.source == "both":
        channels = (("me", row.mic_path), ("others", row.system_path))
        return [(who, Path(path)) for who, path in channels if path]
    return [(None, Path(row.audio_path))] if row.audio_path else []


def _claim(transcript_id: str) -> list[tuple[str | None, Path]] | None:
    """Mark a queued transcript as being worked on; None if it no longer is queued."""
    with session_scope() as session:
        row = session.get(Transcript, transcript_id)
        if row is None or row.status != "queued":
            return None
        inputs = inputs_of(row)
        if not inputs:
            return None
        row.status = "processing"
        return inputs


def _segment(transcript_id: str, line, channel: str | None) -> TranscriptSegment:
    return TranscriptSegment(
        transcript_id=transcript_id,
        channel=channel,
        start=line.start,
        end=line.end,
        text=line.text,
        words=json.dumps(line.words, ensure_ascii=False) if line.words else None,
    )


def _add_line(transcript_id: str, line, channel: str | None = None) -> bool:
    """Save one line as soon as it is heard. False if the transcript was deleted."""
    with session_scope() as session:
        if session.get(Transcript, transcript_id) is None:
            return False
        session.add(_segment(transcript_id, line, channel))
    return True


def _run(transcript_id: str, cancel: threading.Event, before: _Before | None = None) -> None:
    """Transcribe. A first run saves each line as it is heard; a re-run (`before`)
    holds them back and swaps them in at the end."""
    global _running
    if cancel.is_set():
        return  # cancelled while it waited; the row already says so
    inputs = _claim(transcript_id)
    if inputs is None:
        return
    _running = transcript_id
    _progress[transcript_id] = 0.0
    status, error = "completed", None
    details: dict = {}
    heard: list[TranscriptSegment] = []
    try:
        for _, media in inputs:
            if not media.is_file():
                raise TranscribeError("The audio of this transcript is missing.")
        generation_service.release_other_engines(ENGINE)
        duration = 0.0
        for index, (channel, media) in enumerate(inputs):
            result = get_backend(ENGINE).transcribe(media)
            duration = max(duration, result.duration_seconds)
            details.update(
                duration_seconds=duration,
                model_id=catalog.active_model(ENGINE).id,
                warning=result.warning,
            )
            if index == 0:
                details["language"] = result.language
            if not before:
                _update(transcript_id, **details)
            if cancel.is_set():
                break
            for line in result.lines:
                if cancel.is_set():
                    break
                if line.text and before:
                    heard.append(_segment(transcript_id, line, channel))
                elif line.text and not _add_line(transcript_id, line, channel):
                    break
                if result.duration_seconds:
                    done = min(line.end / result.duration_seconds, 1.0)
                    _progress[transcript_id] = (index + done) / len(inputs)
            if cancel.is_set():
                break
        if cancel.is_set():
            status, error = ("failed", _INTERRUPTED) if _stopping else ("cancelled", None)
        elif before and not heard:
            raise TranscribeError("No speech was found.")
    except Exception as exc:  # noqa: BLE001 - the failure must be recorded, not raised
        log.exception("transcription %s failed", transcript_id)
        status, error = "failed", f"{type(exc).__name__}: {exc}"
    finally:
        try:
            settled = {"status": status, "error": error}
            if before and status == "completed":
                settled |= details
            elif before:
                settled, heard = _restored(before, status, error), []
            _finish(transcript_id, [media for _, media in inputs], status, settled, heard)
        finally:
            _running = None
            _progress.pop(transcript_id, None)
            with _lock:
                if _cancels.get(transcript_id) is cancel:
                    del _cancels[transcript_id]
                    _before.pop(transcript_id, None)


def _restored(before: _Before, status: str, error: str | None) -> dict:
    """The state after a re-run that came to nothing. The old text is still there,
    so a transcript that was complete stays so, with a note if something went wrong."""
    if status == "cancelled":
        return {"status": before.status, "error": before.error, "warning": before.warning}
    if before.status == "completed":
        note = f"Transcribing again did not work, so the text is unchanged. ({error})"
        return {"status": "completed", "error": None, "warning": note}
    return {"status": "failed", "error": error, "warning": before.warning}


def keep_audio() -> bool:
    preferences = config.load_settings().get("preferences") or {}
    return bool(preferences.get("keep_transcript_audio", True))


def _finish(
    transcript_id: str, media: list[Path], status: str, settled: dict, lines: list[TranscriptSegment]
) -> None:
    """Settle the audio files, then publish the final state (in that order, so a
    client that sees "completed" also sees the final audio path).

    `status` is how the run went, `settled` what the transcript is now, and
    `lines`, if any, replace the ones it has."""
    with session_scope() as session:
        row = session.get(Transcript, transcript_id)
        exists = row is not None
        owned = [row.audio_path, row.mic_path, row.system_path] if row else []
    if not exists:  # deleted while running
        shutil.rmtree(folder(transcript_id), ignore_errors=True)
        return

    fields: dict = {**settled, "updated_at": dt.datetime.now(dt.timezone.utc)}
    try:
        if status == "completed" and not keep_audio():
            for path in {*media, *(Path(p) for p in owned if p)}:
                path.unlink(missing_ok=True)
            fields.update(audio_path=None, mic_path=None, system_path=None)
        # A failed job keeps the original, so "try again" has the same input.
        elif status != "failed" and len(media) == 1 and media[0].suffix.lower() not in PLAYABLE_SUFFIXES:
            extracted = media[0].with_name("audio.mp3")
            audio.extract_audio(media[0], extracted)
            # Recorded first: if the original can't be removed (it is being played),
            # it merely stays in the folder until the transcript is deleted.
            fields["audio_path"] = str(extracted)
            media[0].unlink(missing_ok=True)
    except (audio.AudioError, OSError):
        log.warning("could not tidy the audio of %s", transcript_id, exc_info=True)
    with session_scope() as session:
        if session.get(Transcript, transcript_id) is None:
            return  # deleted just now
        if lines:
            session.execute(
                delete(TranscriptSegment).where(TranscriptSegment.transcript_id == transcript_id)
            )
            session.add_all(lines)
        session.execute(update(Transcript).where(Transcript.id == transcript_id).values(**fields))


# --------------------------------------------------------------------------
# Reading and changing
# --------------------------------------------------------------------------


def get(session: Session, transcript_id: str) -> Transcript | None:
    return session.get(Transcript, transcript_id)


def segments(session: Session, transcript_id: str, after: int = 0) -> list[TranscriptSegment]:
    query = (
        select(TranscriptSegment)
        .where(TranscriptSegment.transcript_id == transcript_id, TranscriptSegment.id > after)
        .order_by(TranscriptSegment.start, TranscriptSegment.id)
    )
    return list(session.scalars(query).all())


def has_edits(session: Session, transcript_id: str) -> bool:
    query = select(TranscriptSegment.id).where(
        TranscriptSegment.transcript_id == transcript_id, TranscriptSegment.edited.is_(True)
    )
    return session.scalars(query.limit(1)).first() is not None


def search(session: Session, text: str = "") -> list[tuple[Transcript, str | None]]:
    """Every transcript, newest first, or those whose title or text contains `text`.

    The second value is a line to show under the title: the first one that
    matches, or the first one at all.
    """
    needle = text.strip().casefold()
    query = select(Transcript).order_by(Transcript.created_at.desc())
    matches_line = func.vc_casefold(TranscriptSegment.text).contains(needle, autoescape=True)
    if needle:
        hits = select(TranscriptSegment.transcript_id).where(matches_line)
        query = query.where(
            or_(
                func.vc_casefold(Transcript.title).contains(needle, autoescape=True),
                Transcript.id.in_(hits),
            )
        )
    found = []
    for row in session.scalars(query).all():
        line = select(TranscriptSegment.text).where(
            TranscriptSegment.transcript_id == row.id, TranscriptSegment.text != ""
        )
        line = line.order_by(TranscriptSegment.start, TranscriptSegment.id).limit(1)
        snippet = None
        if needle:
            snippet = session.scalars(line.where(matches_line)).first()
        snippet = snippet or session.scalars(line).first()
        found.append((row, _around(snippet, needle) if snippet else None))
    return found


def _around(line: str, needle: str, length: int = 120) -> str:
    """`line` cut to `length`, keeping the match in view."""
    if len(line) <= length:
        return line
    at = max(line.casefold().find(needle), 0) if needle else 0
    start = max(0, min(at - length // 3, len(line) - length))
    piece = line[start : start + length]
    return ("…" if start else "") + piece + ("…" if start + length < len(line) else "")


def rename(session: Session, row: Transcript, title: str) -> Transcript:
    row.title = clean_title(title)
    session.commit()
    return row


def _clean(text: str) -> str:
    # A line stays one line: blank lines inside one would break the subtitle formats.
    return " ".join(text.split())


def _refuse_while_replacing(transcript_id: str) -> None:
    """A change made now would vanish when the new lines are swapped in."""
    if transcript_id in _before:
        raise NotReady("This transcript is being transcribed again. Wait until it is done.")


def edit_line(
    session: Session, row: Transcript, segment_id: int, text: str
) -> TranscriptSegment | None:
    _refuse_while_replacing(row.id)
    segment = session.get(TranscriptSegment, segment_id)
    if segment is None or segment.transcript_id != row.id:
        return None
    text = _clean(text)
    if text != segment.text:
        segment.text = text
        segment.edited = True
        row.updated_at = dt.datetime.now(dt.timezone.utc)
        session.commit()
    return segment


def replace_text(
    session: Session, row: Transcript, find: str, replacement: str, match_case: bool
) -> int:
    """Replace every occurrence of `find` in the lines. Returns how many."""
    _refuse_while_replacing(row.id)
    pattern = re.compile(re.escape(find), 0 if match_case else re.IGNORECASE)
    total = 0
    for segment in segments(session, row.id):
        # A function, so backslashes in the replacement are just characters.
        text, count = pattern.subn(lambda _match: replacement, segment.text)
        if count and text != segment.text:
            segment.text = _clean(text)
            segment.edited = True
            total += count
    if total:
        row.updated_at = dt.datetime.now(dt.timezone.utc)
        session.commit()
    return total


def cancel(session: Session, row: Transcript) -> Transcript:
    """Stop a waiting job now, or a running one after the line it is on."""
    if row.status not in ACTIVE_STATUSES:
        return row
    with _lock:
        event = _cancels.get(row.id)
    if event is not None:
        event.set()
    # Waiting (or orphaned): nothing else will change the row, so do it here.
    if event is None or row.status == "queued":
        with _lock:
            before = _before.pop(row.id, None)
        row.status = "cancelled"
        if before:  # it never began: everything is as it was
            row.status, row.error, row.warning = before.status, before.error, before.warning
        session.commit()
    return row


def retranscribe(session: Session, row: Transcript) -> Transcript:
    """Run the engine over the kept audio again. The lines there are stay until the
    new ones are complete, and stay for good if it fails or is cancelled."""
    if row.status in (*ACTIVE_STATUSES, "recording") or _running == row.id:
        raise NotReady("This transcript is still being worked on.")
    inputs = inputs_of(row)
    if not inputs or not all(path.is_file() for _, path in inputs):
        raise TranscribeError("The audio was not kept, so it can't be transcribed again.")
    require_ready()
    has_lines = select(TranscriptSegment.id).where(TranscriptSegment.transcript_id == row.id)
    before = None
    if session.scalars(has_lines.limit(1)).first() is not None:
        before = _Before(row.status, row.error, row.warning)
    row.status = "queued"
    row.error = row.warning = None
    session.commit()
    queue(row.id, before)
    return row


def remove(session: Session, row: Transcript) -> None:
    """Delete the text and the audio."""
    transcript_id = row.id
    with _lock:
        event = _cancels.get(transcript_id)
        _before.pop(transcript_id, None)
    if event is not None:
        event.set()
    session.delete(row)
    session.commit()
    # A running job may still hold the file; it removes the folder when it stops.
    shutil.rmtree(folder(transcript_id), ignore_errors=True)


def reset_stale_jobs() -> int:
    """Fail anything left mid-flight by a crash or a hard app close."""
    global _stopping
    _stopping = False
    with session_scope() as session:
        result = session.execute(
            update(Transcript)
            .where(Transcript.status.in_(ACTIVE_STATUSES))
            .values(status="failed", error=_INTERRUPTED)
        )
        count = result.rowcount or 0
    if count:
        log.warning("marked %d interrupted transcription(s) as failed", count)
    return count


def shutdown() -> None:
    """Ask a running job to stop, so closing doesn't wait for a long file."""
    global _stopping
    _stopping = True
    with _lock:
        for event in _cancels.values():
            event.set()


# --------------------------------------------------------------------------
# Hand-offs: the Editor, a voice sample, the text of a sample
# --------------------------------------------------------------------------

# A reference clip for voice cloning: long enough to carry a voice, short
# enough for the cloning engines (Qwen3-TTS asks for 10–30 s).
SAMPLE_MIN_SECONDS = 5.0
SAMPLE_MAX_SECONDS = 30.0
SAMPLE_PADDING = 0.15  # a line's times are tight; keep the first and last sound whole
# The text of a sample is meant for clips of that size, not for whole recordings
# (those belong in a transcript, which shows progress and can be cancelled).
SNIPPET_MAX_SECONDS = 120.0
_SNIPPETS_KEPT = 50
_SNIPPET_AGE = 3600.0


def audio_of(row: Transcript, channel: str | None = None) -> Path:
    """The kept audio of a transcript: the file, or one channel of a meeting."""
    if row.status in (*ACTIVE_STATUSES, "recording"):
        raise NotReady("This transcript is still being worked on.")
    raw = row.audio_path
    if row.source == "both" and channel in ("me", "others"):
        raw = row.mic_path if channel == "me" else row.system_path
    path = Path(raw) if raw else None
    if path is None or not path.is_file() or not is_managed(path):
        raise TranscribeError("The audio was not kept, so there is nothing to hand over.")
    return path


def to_asset(session: Session, row: Transcript):
    """Put the recording in the Editor's media bin, as a clip of its own."""
    source = audio_of(row)
    try:
        return edit_service.import_file(session, row.title, "clip", source)
    except edit_service.EditError as exc:
        raise TranscribeError(str(exc)) from exc


def voice_sample(row: Transcript, channel: str | None, start: float, end: float) -> bytes:
    """A WAV of [start, end] seconds of one speaker, to be a voice's reference clip."""
    length = end - start
    if not SAMPLE_MIN_SECONDS <= length <= SAMPLE_MAX_SECONDS:
        raise TranscribeError(
            f"A voice sample takes {SAMPLE_MIN_SECONDS:g} to {SAMPLE_MAX_SECONDS:g} seconds "
            f"of speech; this is {length:.0f}."
        )
    source = audio_of(row, channel)
    config.TMP_DIR.mkdir(parents=True, exist_ok=True)
    target = config.TMP_DIR / f"sample-{uuid.uuid4().hex}.wav"
    try:
        audio.trim(
            source, target, max(0.0, start - SAMPLE_PADDING), end + SAMPLE_PADDING
        )
        return target.read_bytes()
    except audio.AudioError as exc:
        raise TranscribeError("That part of the audio could not be cut out.") from exc
    finally:
        target.unlink(missing_ok=True)


# The text of a short clip (the Profiles page fills in a sample's transcript with
# it). Nothing is stored: a job lives in memory only, for an hour.
_snippets: dict[str, dict] = {}


def _snippet_set(snippet_id: str, **fields) -> None:
    with _lock:
        if snippet_id in _snippets:
            _snippets[snippet_id].update(fields)


def start_snippet(filename: str, stream: BinaryIO) -> str:
    """Queue the text of an uploaded clip; the answer is a job id for `snippet`."""
    require_ready()
    snippet_id = uuid.uuid4().hex
    config.TMP_DIR.mkdir(parents=True, exist_ok=True)
    path = config.TMP_DIR / f"snippet-{snippet_id}{_suffix(filename)}"
    try:
        with path.open("wb") as target:
            shutil.copyfileobj(stream, target, 1024 * 1024)
        duration = audio.probe_duration(path)
        if duration is None:
            raise TranscribeError("That file could not be read as audio.")
        if duration > SNIPPET_MAX_SECONDS:
            raise TranscribeError(
                f"That clip is {duration / 60:.1f} minutes long. A voice sample is "
                f"{SAMPLE_MIN_SECONDS:g} to {SAMPLE_MAX_SECONDS:g} seconds."
            )
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    now = time.monotonic()
    with _lock:
        for old in [key for key, job in _snippets.items() if now - job["at"] > _SNIPPET_AGE]:
            del _snippets[old]
        while len(_snippets) >= _SNIPPETS_KEPT:
            del _snippets[next(iter(_snippets))]
        _snippets[snippet_id] = {
            "id": snippet_id,
            "status": "queued",
            "text": None,
            "language": None,
            "error": None,
            "at": now,
        }
    generation_service.submit(_run_snippet, snippet_id, path)
    return snippet_id


def snippet(snippet_id: str) -> dict | None:
    with _lock:
        job = _snippets.get(snippet_id)
        return dict(job) if job else None


def _run_snippet(snippet_id: str, path: Path) -> None:
    _snippet_set(snippet_id, status="processing")
    try:
        generation_service.release_other_engines(ENGINE)
        result = get_backend(ENGINE).transcribe(path)
        text = " ".join(line.text.strip() for line in result.lines if line.text.strip())
        _snippet_set(snippet_id, status="completed", text=text, language=result.language)
    except Exception as exc:  # noqa: BLE001 - the failure is the job's answer
        log.exception("transcribing a sample %s failed", snippet_id)
        _snippet_set(snippet_id, status="failed", error=f"{type(exc).__name__}: {exc}")
    finally:
        path.unlink(missing_ok=True)


# --------------------------------------------------------------------------
# Export
# --------------------------------------------------------------------------


def _stamp(seconds: float, separator: str) -> str:
    millis = max(0, round(seconds * 1000))
    hours, millis = divmod(millis, 3_600_000)
    minutes, millis = divmod(millis, 60_000)
    secs, millis = divmod(millis, 1000)
    return f"{hours:02}:{minutes:02}:{secs:02}{separator}{millis:03}"


def _clock(seconds: float) -> str:
    total = max(0, int(seconds))
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours}:{minutes:02}:{secs:02}" if hours else f"{minutes:02}:{secs:02}"


def _cues(lines: list[TranscriptSegment], separator: str) -> list[str]:
    cues = []
    for line in lines:
        end = max(line.end, line.start + 0.001)  # a cue must end after it starts
        cues.append(f"{_stamp(line.start, separator)} --> {_stamp(end, separator)}")
    return cues


# How a speaker is named in an export, unless the caller has words of its own (the
# UI passes them in its language). The JSON keeps the raw channel.
SPEAKERS = {"me": "Me", "others": "Others"}


def export_text(
    session: Session, row: Transcript, fmt: str, speakers: dict[str, str] | None = None
) -> str:
    if fmt not in EXPORT_FORMATS:
        raise TranscribeError(f"unknown export format: {fmt}")
    names = {key: _clean((speakers or {}).get(key) or "") or name for key, name in SPEAKERS.items()}

    def who(line: TranscriptSegment) -> str:
        return names.get(line.channel or "", "")

    lines = [line for line in segments(session, row.id) if line.text]
    if fmt == "txt":
        return "".join(f"{who(line) + ': ' if line.channel else ''}{line.text}\n" for line in lines)
    if fmt == "md":
        body = "".join(
            f"\n**{_clock(line.start)}** {'**' + who(line) + ':** ' if line.channel else ''}{line.text}\n"
            for line in lines
        )
        return f"# {row.title}\n{body}"
    if fmt == "srt":
        return "\n".join(
            f"{index}\n{cue}\n{who(line) + ': ' if line.channel else ''}{line.text}\n"
            for index, (cue, line) in enumerate(zip(_cues(lines, ","), lines), start=1)
        )
    if fmt == "vtt":
        escape = lambda text: text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        # A voice span names the speaker, which players show as a label.
        voice = lambda line: f"<v {escape(who(line))}>" if line.channel else ""
        body = "\n".join(
            f"{cue}\n{voice(line)}{escape(line.text)}\n"
            for cue, line in zip(_cues(lines, "."), lines)
        )
        return f"WEBVTT\n\n{body}"
    return json.dumps(
        {
            "title": row.title,
            "language": row.language,
            "duration_seconds": row.duration_seconds,
            "segments": [
                {
                    "start": line.start,
                    "end": line.end,
                    "channel": line.channel,
                    "text": line.text,
                    # An edited line no longer matches its word times.
                    "words": None if line.edited or not line.words else json.loads(line.words),
                }
                for line in lines
            ],
        },
        ensure_ascii=False,
        indent=2,
    )


def export_name(row: Transcript, fmt: str) -> str:
    return f"{slugify(row.title, 'transcript')}.{fmt}"


def export_file(
    session: Session, row: Transcript, fmt: str, speakers: dict[str, str] | None = None
) -> Path:
    """Write the export into the transcript's folder, so it can be shown to the user."""
    text = export_text(session, row, fmt, speakers)
    path = folder(row.id) / export_name(row, fmt)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path
