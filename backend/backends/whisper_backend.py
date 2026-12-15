"""Whisper large-v3-turbo through faster-whisper: files and clips to timed text.

Installed on demand from the Models page (`ctranslate2`, `av`, `faster-whisper`),
and queued on the one job worker like every other GPU engine.

CTranslate2 needs cuBLAS (CUDA 12) and cuDNN 9 at run time and ships neither
completely. The runtime's `torch/lib` has both, and importing torch loads every
DLL in that folder — so **torch is imported before faster_whisper**. Without
that, loading on the GPU fails with "cublas64_12.dll is not found".

The file is decoded with the app's ffmpeg, not with faster-whisper's own
`decode_audio`: that one passes `metadata_errors` to `av.open`, which the pinned
`av` no longer accepts, so it fails on every file.
"""

from __future__ import annotations

import gc
import importlib.util
import logging
import os
from collections.abc import Iterator
from pathlib import Path

import catalog
import config
from backends import device as devices
from backends.base import BackendUnavailable, Transcription, TranscriptLine
from utils import audio

log = logging.getLogger(__name__)

SAMPLE_RATE = 16000
_MODULES = ("faster_whisper", "ctranslate2", "av")
# CUDA compute capability from which the card does float16 natively (Volta on).
# Older cards (Pascal) keep the int8 weights and compute in float32.
_FLOAT16_CAPABILITY = 7


class UnreadableAudio(ValueError):
    """The file holds nothing that can be decoded as sound."""


class WhisperBackend:
    name = "whisper"
    kind = "transcribe"
    label = "Whisper"
    optional = True

    def __init__(self) -> None:
        self._model = None
        self._device: str | None = None
        self._warning: str | None = None

    # --- lifecycle ------------------------------------------------------

    def available(self) -> bool:
        try:
            return all(importlib.util.find_spec(module) is not None for module in _MODULES)
        except (ImportError, ValueError):
            return False

    def is_loaded(self) -> bool:
        return self._model is not None

    def device(self) -> str | None:
        return self._device if self._model is not None else None

    def unload(self) -> None:
        if self._model is None:
            return
        self._model = None
        self._device = None
        self._warning = None
        gc.collect()  # CTranslate2 frees its VRAM when the model object goes
        devices.release_gpu_memory()

    def load(self) -> None:
        if self._model is not None:
            return
        if not self.available():
            raise BackendUnavailable(
                "Transcription is not installed. Install it from the Models page."
            )
        path = str(self._model_dir())
        try:
            import torch  # noqa: F401, PLC0415 - loads the CUDA DLLs CTranslate2 needs
        except ImportError:
            pass
        from faster_whisper import WhisperModel  # noqa: PLC0415

        warning = None
        capability = devices.cuda_capability()
        if capability is not None:
            compute = "int8_float16" if capability[0] >= _FLOAT16_CAPABILITY else "int8_float32"
            try:
                self._model = WhisperModel(
                    path, device="cuda", compute_type=compute, local_files_only=True
                )
                self._device, self._warning = "cuda", None
                return
            except Exception as exc:  # noqa: BLE001 - the CPU still works
                log.warning("Whisper could not use the GPU", exc_info=True)
                reason = (str(exc).strip().splitlines() or [type(exc).__name__])[0]
                warning = (
                    f"The GPU could not be used ({reason}), so this was transcribed on the "
                    "CPU, which is much slower."
                )
        self._model = WhisperModel(
            path,
            device="cpu",
            compute_type="int8",
            cpu_threads=min(devices.MAX_CPU_THREADS, os.cpu_count() or 4),
            local_files_only=True,
        )
        self._device, self._warning = "cpu", warning

    def _model_dir(self) -> Path:
        """The downloaded snapshot. Never fetches: that is the Models page's job."""
        from huggingface_hub import snapshot_download  # noqa: PLC0415

        spec = catalog.active_model(self.name)
        try:
            path = Path(
                snapshot_download(
                    spec.repo_id, cache_dir=str(config.models_dir()), local_files_only=True
                )
            )
        except Exception as exc:  # noqa: BLE001 - "not in the cache" comes in several types
            raise BackendUnavailable(
                f"{spec.title} is not downloaded. Get it from the Models page."
            ) from exc
        if not (path / "model.bin").is_file():
            raise BackendUnavailable(
                f"{spec.title} is not completely downloaded. Get it from the Models page."
            )
        return path

    # --- work -----------------------------------------------------------

    def transcribe(self, path: Path) -> Transcription:
        self.load()
        samples = _decode(path)
        duration = len(samples) / SAMPLE_RATE
        result = Transcription(
            duration_seconds=duration, lines=iter(()), device=self._device, warning=self._warning
        )
        if not duration:
            return result
        # Only the stretches with speech are decoded, each as a clip of its own. The
        # built-in `vad_filter` glues them into one signal and maps the times back,
        # and a line that begins right after a long silence can land at the end of
        # the speech before it (13 s early, seen on the quiet channel of a meeting).
        clips = _speech_clips(samples)
        if not clips:
            return result
        # Not conditioned on the previous text: otherwise one passage written without
        # capitals or punctuation sets the style for everything after it (seen with
        # German), and long files can get stuck repeating themselves.
        segments, info = self._model.transcribe(
            samples,
            word_timestamps=True,
            vad_filter=False,
            clip_timestamps=clips,
            condition_on_previous_text=False,
        )
        result.language = info.language
        result.lines = _lines(segments)
        return result


def _speech_clips(samples) -> list[float]:
    """Where the speech is, as `clip_timestamps`: start, end, start, end… in seconds.
    Found as `vad_filter` would find it (Silero, speech split at 2 s of silence)."""
    from faster_whisper.vad import VadOptions, get_speech_timestamps  # noqa: PLC0415

    clips: list[float] = []
    for chunk in get_speech_timestamps(samples, VadOptions(), sampling_rate=SAMPLE_RATE):
        clips += [chunk["start"] / SAMPLE_RATE, chunk["end"] / SAMPLE_RATE]
    return clips


def _decode(path: Path):
    import numpy as np  # noqa: PLC0415

    try:
        raw = audio.decode_mono(path, SAMPLE_RATE)
    except audio.AudioError as exc:
        log.info("could not decode %s: %s", path, exc)
        raise UnreadableAudio(
            "No sound could be read from this file. Is it an audio or video file "
            "with a sound track?"
        ) from exc
    return np.frombuffer(raw, dtype=np.float32)


def _lines(segments) -> Iterator[TranscriptLine]:
    for segment in segments:
        words = [
            [round(float(w.start), 3), round(float(w.end), 3), w.word]
            for w in (segment.words or ())
        ]
        yield TranscriptLine(
            start=round(float(segment.start), 3),
            end=round(float(segment.end), 3),
            text=segment.text.strip(),
            words=words or None,
        )
