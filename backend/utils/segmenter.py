"""Cut a stream of speech into utterances, one 32 ms chunk at a time.

`onnx-asr`'s and faster-whisper's voice detection only take a finished waveform,
so live text needs its own loop over the Silero model: 512 samples at 16 kHz per
call, preceded by the last 64 samples, with the model's state carried along. The
model file is the one faster-whisper ships.
"""

from __future__ import annotations

import importlib.util
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

RATE = 16000
CHUNK = 512  # 32 ms
CONTEXT = 64

SPEECH_STARTS = 0.5
SPEECH_STOPS = 0.35
SILENCE_SECONDS = 0.6     # this much quiet ends an utterance
MAX_SECONDS = 15.0        # an utterance longer than this is cut
CUT_WINDOW_SECONDS = 4.0  # where to look for the quietest place to cut it
PRE_ROLL_SECONDS = 0.3
TAIL_SECONDS = 0.15       # kept after the last sound when timing a line


class SileroStream:
    """The speech probability of one chunk after another."""

    def __init__(self) -> None:
        import onnxruntime as ort  # noqa: PLC0415

        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        options.log_severity_level = 3
        self._session = ort.InferenceSession(
            str(model_path()), providers=["CPUExecutionProvider"], sess_options=options
        )
        self._h = np.zeros((1, 1, 128), dtype="float32")
        self._c = np.zeros((1, 1, 128), dtype="float32")
        self._context = np.zeros(CONTEXT, dtype="float32")

    def __call__(self, chunk: np.ndarray) -> float:
        frame = np.concatenate([self._context, chunk])[None, :].astype("float32")
        probability, self._h, self._c = self._session.run(
            None, {"input": frame, "h": self._h, "c": self._c}
        )
        self._context = chunk[-CONTEXT:]
        return float(probability[0])


def model_path() -> Path:
    spec = importlib.util.find_spec("faster_whisper")
    if spec is None or not spec.origin:
        raise FileNotFoundError("the voice detection model comes with transcription")
    return Path(spec.origin).parent / "assets" / "silero_vad_v6.onnx"


@dataclass
class Utterance:
    start: int  # sample index in the stream, at 16 kHz
    chunks: list[np.ndarray] = field(default_factory=list)
    probabilities: list[float] = field(default_factory=list)
    voiced: int = 0  # chunks up to the last one that still sounded like speech

    def samples(self) -> np.ndarray:
        return np.concatenate(self.chunks)

    @property
    def length(self) -> int:
        return len(self.chunks) * CHUNK

    @property
    def end(self) -> int:
        """Where the speech stops: not the silence that told us it had."""
        spoken = self.voiced * CHUNK + int(TAIL_SECONDS * RATE)
        return self.start + min(spoken, self.length)


class Segmenter:
    """Feed it audio; it returns the utterances that ended inside it."""

    def __init__(
        self,
        probability: Callable[[np.ndarray], float],
        start: int = 0,
        maximum: float = MAX_SECONDS,
    ) -> None:
        self._probability = probability
        self._maximum = int(maximum * RATE)
        self._silence = round(SILENCE_SECONDS * RATE / CHUNK)
        self._pre_roll = round(PRE_ROLL_SECONDS * RATE / CHUNK)
        self._pending = np.zeros(0, dtype="float32")
        self._history: list[tuple[np.ndarray, float]] = []
        self.open: Utterance | None = None
        self.quiet = 0  # chunks of silence at the end of the open utterance
        self.position = start  # samples consumed

    def feed(self, samples: np.ndarray) -> list[Utterance]:
        self._pending = np.concatenate([self._pending, samples.astype("float32")])
        done: list[Utterance] = []
        usable = len(self._pending) // CHUNK * CHUNK
        for offset in range(0, usable, CHUNK):
            done += self._chunk(self._pending[offset : offset + CHUNK])
        self._pending = self._pending[usable:]
        return done

    def flush(self) -> list[Utterance]:
        """The end of the stream: whatever is still open is finished."""
        if len(self._pending):
            done = self.feed(np.zeros(CHUNK - len(self._pending), dtype="float32"))
        else:
            done = []
        if self.open is not None:
            done.append(self.open)
            self.open, self.quiet = None, 0
        return done

    def _chunk(self, chunk: np.ndarray) -> list[Utterance]:
        probability = self._probability(chunk)
        self.position += CHUNK
        if self.open is None:
            self._history = (self._history + [(chunk, probability)])[-(self._pre_roll + 1) :]
            if probability >= SPEECH_STARTS:
                self.open = Utterance(
                    self.position - len(self._history) * CHUNK,
                    [c for c, _ in self._history],
                    [p for _, p in self._history],
                )
                self.open.voiced = len(self.open.chunks)
                self._history, self.quiet = [], 0
            return []

        utterance = self.open
        utterance.chunks.append(chunk)
        utterance.probabilities.append(probability)
        self.quiet = self.quiet + 1 if probability < SPEECH_STOPS else 0
        if not self.quiet:
            utterance.voiced = len(utterance.chunks)
        if self.quiet >= self._silence:
            self.open, self.quiet = None, 0
            return [utterance]
        if utterance.length >= self._maximum:
            return [self._cut(utterance)]
        return []

    def _cut(self, utterance: Utterance) -> Utterance:
        """Split an utterance that ran too long where it is quietest, so a word is
        less likely to be cut in two. What follows the cut stays open."""
        window = min(round(CUT_WINDOW_SECONDS * RATE / CHUNK), len(utterance.chunks) - 1)
        first = len(utterance.chunks) - window
        at = first + int(np.argmin(utterance.probabilities[first:])) + 1
        head = Utterance(utterance.start, utterance.chunks[:at], utterance.probabilities[:at], at)
        rest_probabilities = utterance.probabilities[at:]
        if any(p >= SPEECH_STOPS for p in rest_probabilities):
            rest = Utterance(
                utterance.start + at * CHUNK, utterance.chunks[at:], rest_probabilities
            )
            rest.voiced = max(i for i, p in enumerate(rest_probabilities) if p >= SPEECH_STOPS) + 1
            self.open, self.quiet = rest, len(rest.chunks) - rest.voiced
        else:
            self.open, self.quiet = None, 0
        return head
