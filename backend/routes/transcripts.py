"""/api/transcripts — speech to text: create, read, edit, export."""

from __future__ import annotations

import json
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from sqlalchemy.orm import Session

from database.models import Transcript, TranscriptSegment
from database.session import get_session
from models import (
    AssetOut,
    ExportedFile,
    LiveStart,
    PartialLine,
    ReplaceRequest,
    ReplaceResult,
    SegmentEdit,
    SnippetOut,
    TranscriptionEngineOut,
    TranscriptOut,
    TranscriptRename,
    TranscriptSegmentOut,
    TranscriptSummary,
    VoiceSampleRequest,
)
from services import live_service
from services import transcribe_service as service

router = APIRouter(prefix="/api/transcripts", tags=["transcripts"])

ExportFormat = Literal["txt", "md", "srt", "vtt", "json"]

_MEDIA_TYPES = {
    "txt": "text/plain",
    "md": "text/markdown",
    "srt": "application/x-subrip",
    "vtt": "text/vtt",
    "json": "application/json",
}


def _fail(exc: service.TranscribeError) -> HTTPException:
    return HTTPException(
        status_code=409 if isinstance(exc, service.NotReady) else 400, detail=str(exc)
    )


def _row(session: Session, transcript_id: str) -> Transcript:
    row = service.get(session, transcript_id)
    if row is None:
        raise HTTPException(status_code=404, detail="transcript not found")
    return row


def _segment(segment: TranscriptSegment) -> TranscriptSegmentOut:
    words = None
    if segment.words and not segment.edited:  # an edit makes the word times stale
        words = json.loads(segment.words)
    return TranscriptSegmentOut(
        id=segment.id,
        channel=segment.channel,
        start=segment.start,
        end=segment.end,
        text=segment.text,
        words=words,
        edited=segment.edited,
    )


def _summary(row: Transcript, snippet: str | None = None) -> TranscriptSummary:
    return TranscriptSummary(
        id=row.id,
        title=row.title,
        source=row.source,
        status=row.status,
        language=row.language,
        duration_seconds=row.duration_seconds,
        created_at=row.created_at,
        updated_at=row.updated_at,
        error=row.error,
        progress=(
            live_service.progress_of(row.id)
            if row.status == "recording"
            else service.progress_of(row.id)
        ),
        snippet=snippet,
        live=live_service.is_live(row.id),
    )


def _detail(session: Session, row: Transcript, after: int = 0) -> TranscriptOut:
    session.refresh(row)  # the worker writes from its own session
    # Read before the lines: a sentence that is finished in between then shows
    # twice for one poll, instead of vanishing for one.
    partials = live_service.partials_of(row.id)
    return TranscriptOut(
        **_summary(row).model_dump(),
        model_id=row.model_id,
        warning=row.warning,
        audio_path=row.audio_path,
        edited=service.has_edits(session, row.id),
        segments=[_segment(item) for item in service.segments(session, row.id, after)],
        partials=[PartialLine(channel=channel, text=text) for channel, text in partials],
    )


# Declared before the `/{transcript_id}` routes so "engine" is never read as an id.
@router.get("/engine", response_model=TranscriptionEngineOut)
def engine(name: Literal["whisper", "parakeet"] = "whisper") -> TranscriptionEngineOut:
    """Installed / downloaded / loaded — drives the install card (Whisper, for
    files) and the live-text choice of a recording (Parakeet)."""
    status = live_service if name == "parakeet" else service
    return TranscriptionEngineOut(**status.engine_status())


# A short clip's text, for the Profiles page. Declared before the `/{transcript_id}`
# routes so "snippets" is never read as an id.
@router.post("/snippets", response_model=SnippetOut, status_code=202)
def start_snippet(file: UploadFile = File(...)) -> SnippetOut:
    try:
        snippet_id = service.start_snippet(file.filename or "", file.file)
    except service.TranscribeError as exc:
        raise _fail(exc) from exc
    return SnippetOut(**service.snippet(snippet_id))


@router.get("/snippets/{snippet_id}", response_model=SnippetOut)
def read_snippet(snippet_id: str) -> SnippetOut:
    job = service.snippet(snippet_id)
    if job is None:
        raise HTTPException(status_code=404, detail="That job was not found.")
    return SnippetOut(**job)


@router.post("/live", response_model=TranscriptSummary)
def follow(request: LiveStart, session: Session = Depends(get_session)) -> TranscriptSummary:
    """Start (or carry on) reading a recording. Safe to repeat."""
    try:
        row = live_service.start(session, request.recording_id, request.title)
    except service.TranscribeError as exc:
        raise _fail(exc) from exc
    return _summary(row)


@router.post("/{transcript_id}/stop", response_model=TranscriptSummary, status_code=202)
def stop(transcript_id: str, session: Session = Depends(get_session)) -> TranscriptSummary:
    """The recording has ended (or was cut off): finish its transcript."""
    row = live_service.finish(session, _row(session, transcript_id))
    return _summary(row)


@router.get("", response_model=list[TranscriptSummary])
def list_transcripts(
    q: str = Query("", max_length=200), session: Session = Depends(get_session)
) -> list[TranscriptSummary]:
    return [_summary(row, snippet) for row, snippet in service.search(session, q)]


# A plain `def`: copying a large upload to disk must not block the event loop.
@router.post("", response_model=TranscriptOut, status_code=201)
def create(
    file: UploadFile | None = File(None),
    generation_id: str | None = Form(None),
    asset_id: str | None = Form(None),
    session: Session = Depends(get_session),
) -> TranscriptOut:
    if sum(bool(value) for value in (file, generation_id, asset_id)) != 1:
        raise HTTPException(status_code=400, detail="give one file, generation or asset")
    try:
        if file is not None:
            row = service.create_from_upload(session, file.filename or "", file.file)
        else:
            row = service.create_from_clip(session, generation_id, asset_id)
    except service.TranscribeError as exc:
        raise _fail(exc) from exc
    return _detail(session, row)


@router.get("/{transcript_id}", response_model=TranscriptOut)
def read(
    transcript_id: str, after: int = Query(0, ge=0), session: Session = Depends(get_session)
) -> TranscriptOut:
    """`after` returns only the lines added since that line id (polling)."""
    return _detail(session, _row(session, transcript_id), after)


@router.patch("/{transcript_id}", response_model=TranscriptOut)
def rename(
    transcript_id: str, request: TranscriptRename, session: Session = Depends(get_session)
) -> TranscriptOut:
    row = service.rename(session, _row(session, transcript_id), request.title)
    return _detail(session, row)


@router.delete("/{transcript_id}", status_code=204, response_model=None)
def delete(transcript_id: str, session: Session = Depends(get_session)) -> None:
    row = _row(session, transcript_id)
    live_service.discard(row.id)  # it has the recording's file open
    service.remove(session, row)


@router.patch("/{transcript_id}/segments/{segment_id}", response_model=TranscriptSegmentOut)
def edit_line(
    transcript_id: str,
    segment_id: int,
    request: SegmentEdit,
    session: Session = Depends(get_session),
) -> TranscriptSegmentOut:
    try:
        segment = service.edit_line(session, _row(session, transcript_id), segment_id, request.text)
    except service.TranscribeError as exc:
        raise _fail(exc) from exc
    if segment is None:
        raise HTTPException(status_code=404, detail="line not found")
    return _segment(segment)


@router.post("/{transcript_id}/replace", response_model=ReplaceResult)
def replace(
    transcript_id: str, request: ReplaceRequest, session: Session = Depends(get_session)
) -> ReplaceResult:
    row = _row(session, transcript_id)
    try:
        count = service.replace_text(
            session, row, request.find, request.replace, request.match_case
        )
    except service.TranscribeError as exc:
        raise _fail(exc) from exc
    return ReplaceResult(replaced=count, transcript=_detail(session, row))


@router.post("/{transcript_id}/cancel", response_model=TranscriptOut)
def cancel(transcript_id: str, session: Session = Depends(get_session)) -> TranscriptOut:
    row = service.cancel(session, _row(session, transcript_id))
    return _detail(session, row)


@router.post("/{transcript_id}/retranscribe", response_model=TranscriptOut, status_code=202)
def retranscribe(transcript_id: str, session: Session = Depends(get_session)) -> TranscriptOut:
    row = _row(session, transcript_id)
    try:
        row = service.retranscribe(session, row)
    except service.TranscribeError as exc:
        raise _fail(exc) from exc
    return _detail(session, row)


@router.post("/{transcript_id}/to-asset", response_model=AssetOut, status_code=201)
def to_asset(transcript_id: str, session: Session = Depends(get_session)) -> AssetOut:
    """Put the recording in the Editor's media bin."""
    try:
        return service.to_asset(session, _row(session, transcript_id))
    except service.TranscribeError as exc:
        raise _fail(exc) from exc


# A plain `def`: cutting the audio runs ffmpeg, which must not block the event loop.
@router.post("/{transcript_id}/voice-sample")
def voice_sample(
    transcript_id: str, request: VoiceSampleRequest, session: Session = Depends(get_session)
) -> Response:
    """A WAV of one speaker's stretch of the audio, as a voice's reference clip."""
    row = _row(session, transcript_id)
    try:
        wav = service.voice_sample(row, request.channel, request.start, request.end)
    except service.TranscribeError as exc:
        raise _fail(exc) from exc
    return Response(wav, media_type="audio/wav")


def _speakers(
    me: str | None = Query(None, max_length=40), others: str | None = Query(None, max_length=40)
) -> dict[str, str]:
    """What the two sides of a meeting are called, in the language of the UI."""
    return {"me": me or "", "others": others or ""}


@router.get("/{transcript_id}/export")
def export(
    transcript_id: str,
    format: ExportFormat = "txt",  # noqa: A002 - the query parameter's name
    speakers: dict[str, str] = Depends(_speakers),
    session: Session = Depends(get_session),
) -> Response:
    row = _row(session, transcript_id)
    name = service.export_name(row, format)
    return Response(
        service.export_text(session, row, format, speakers),
        media_type=f"{_MEDIA_TYPES[format]}; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


@router.post("/{transcript_id}/export", response_model=ExportedFile, status_code=201)
def export_to_file(
    transcript_id: str,
    format: ExportFormat = "txt",  # noqa: A002
    speakers: dict[str, str] = Depends(_speakers),
    session: Session = Depends(get_session),
) -> ExportedFile:
    """Save the export beside the recording; the UI then shows it in the file manager."""
    path = service.export_file(session, _row(session, transcript_id), format, speakers)
    return ExportedFile(path=str(path))
