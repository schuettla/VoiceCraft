"""/api/dictation — hotkey dictation into other applications.

The desktop shell records the microphone while the key is held and drives these
three calls from its small indicator window: `start` when the key goes down,
`finish` when it comes up (it answers with the text), `cancel` for Esc.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from models import DictationResult, DictationStart
from services import live_service
from services import transcribe_service as service

router = APIRouter(prefix="/api/dictation", tags=["dictation"])


def _fail(exc: service.TranscribeError) -> HTTPException:
    return HTTPException(
        status_code=409 if isinstance(exc, service.NotReady) else 400, detail=str(exc)
    )


# Plain `def`s: `finish` waits for the last sentence and must not block the event loop.
@router.post("/start", status_code=204, response_model=None)
def start(request: DictationStart) -> None:
    try:
        live_service.start_dictation(request.recording_id)
    except service.TranscribeError as exc:
        raise _fail(exc) from exc


@router.post("/finish", response_model=DictationResult)
def finish(request: DictationStart) -> DictationResult:
    try:
        text, complete = live_service.finish_dictation(request.recording_id)
        return DictationResult(text=text, complete=complete)
    except service.TranscribeError as exc:
        raise _fail(exc) from exc


@router.post("/cancel", status_code=204, response_model=None)
def cancel(request: DictationStart) -> None:
    try:
        live_service.cancel_dictation(request.recording_id)
    except service.TranscribeError as exc:
        raise _fail(exc) from exc
