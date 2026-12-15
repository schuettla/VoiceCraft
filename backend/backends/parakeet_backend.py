"""Parakeet TDT 0.6B v3 (int8) through onnx-asr: the live text of a recording.

It runs on the CPU, so it takes no VRAM and doesn't wait behind a job on the GPU
worker. `uses_gpu = False` tells the unload-before-job rule to leave it alone;
it has its own idle rule, and is never unloaded while a recording is running
(`holding`).

Installed with transcription (`onnx-asr`); the weights are downloaded on the
Models page and only ever read from the local cache.
"""

from __future__ import annotations

import gc
import importlib.util
import logging
import os
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import catalog
import config
from backends.base import BackendUnavailable

log = logging.getLogger(__name__)

SAMPLE_RATE = 16000
_MODEL = "nemo-parakeet-tdt-0.6b-v3"
# faster_whisper for the voice detection model it ships (utils/segmenter.py).
_MODULES = ("onnx_asr", "onnxruntime", "faster_whisper")
# 10 s of audio takes 1.1 s with 4 threads and 1.0 s with 6 or 8 (Phase 0), and
# the rest of the machine should stay responsive.
_MAX_THREADS = 6


class ParakeetBackend:
    name = "parakeet"
    kind = "transcribe"
    label = "Parakeet"
    optional = True
    uses_gpu = False

    def __init__(self) -> None:
        self._model = None
        self._lock = threading.RLock()
        self._holders = 0
        self.last_used = time.monotonic()

    # --- lifecycle ------------------------------------------------------

    def available(self) -> bool:
        try:
            return all(importlib.util.find_spec(module) is not None for module in _MODULES)
        except (ImportError, ValueError):
            return False

    def is_loaded(self) -> bool:
        return self._model is not None

    def device(self) -> str | None:
        return "cpu" if self._model is not None else None

    def busy(self) -> bool:
        """A recording is using it, or hotkey dictation is on: the first press
        should not wait for the model to load."""
        return self._holders > 0 or bool(config.preference("dictation_enabled", False))

    @contextmanager
    def holding(self) -> Iterator[None]:
        """Keep the model in memory for as long as the block runs."""
        with self._lock:
            self._holders += 1
        try:
            yield
        finally:
            with self._lock:
                self._holders -= 1
                self.last_used = time.monotonic()

    def load(self) -> None:
        with self._lock:
            if self._model is not None:
                return
            if not self.available():
                raise BackendUnavailable(
                    "Transcription is not installed. Install it from the Models page."
                )
            path = self._model_dir()
            import onnx_asr  # noqa: PLC0415
            import onnxruntime as ort  # noqa: PLC0415

            options = ort.SessionOptions()
            options.intra_op_num_threads = max(1, min(_MAX_THREADS, (os.cpu_count() or 4) // 2))
            options.log_severity_level = 3
            self._model = onnx_asr.load_model(
                _MODEL,
                path=path,
                quantization="int8",
                sess_options=options,
                providers=["CPUExecutionProvider"],
            ).with_timestamps()
            self.last_used = time.monotonic()

    def unload(self) -> None:
        with self._lock:
            if self._model is None or self._holders:
                return
            self._model = None
            gc.collect()

    def _model_dir(self) -> Path:
        """The downloaded snapshot. Never fetches: that is the Models page's job."""
        from huggingface_hub import snapshot_download  # noqa: PLC0415

        spec = catalog.active_model(self.name)
        missing = f"{spec.title} is not downloaded. Get it from the Models page."
        try:
            path = Path(
                snapshot_download(
                    spec.repo_id, cache_dir=str(config.models_dir()), local_files_only=True
                )
            )
        except Exception as exc:  # noqa: BLE001 - "not in the cache" comes in several types
            raise BackendUnavailable(missing) from exc
        if not all((path / name).is_file() for name in spec.allow_patterns):
            raise BackendUnavailable(missing)
        return path

    # --- work -----------------------------------------------------------

    def recognize(self, samples) -> tuple[str, list[tuple[float, float, str]]]:
        """The text of 16 kHz mono float samples, and its words as
        (start, end, word) in seconds from the first sample."""
        with self._lock:
            self.load()
            result = self._model.recognize(samples, sample_rate=SAMPLE_RATE)
            self.last_used = time.monotonic()
        return result.text.strip(), words(result, len(samples) / SAMPLE_RATE)


def words(result, duration: float) -> list[tuple[float, float, str]]:
    """Join the model's word pieces (a leading space starts a word) into words.

    The form matches Whisper's: each word keeps its leading space. A word ends
    where the next one starts.
    """
    tokens, starts = result.tokens or [], result.timestamps or []
    found: list[list] = []
    for token, start in zip(tokens, starts):
        if token.startswith(" ") or not found:
            found.append([start, token])
        else:
            found[-1][1] += token
    ends = result.end_timestamps or []
    last_end = ends[-1] if ends else duration
    return [
        (
            round(start, 3),
            round(min(found[i + 1][0] if i + 1 < len(found) else max(last_end, start), duration), 3),
            word,
        )
        for i, (start, word) in enumerate(found)
        if word.strip()
    ]
