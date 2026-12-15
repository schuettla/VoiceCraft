"""Speech enhancement: fill in the high frequencies a TTS engine leaves out.

The speech engines write 24 kHz audio, so nothing above 12 kHz exists in it.
LavaSR predicts that band; the result is a 48 kHz file.

The engine's own audio is kept up to just below its Nyquist frequency and only
what lies above comes from the model. LavaSR's own pipeline first cuts the input
to 16 kHz and replaces everything above 8 kHz, which would throw away real
detail the engine produced.

It runs on the CPU (about 20× faster than real time) and loads per job (well
under a second), so it takes no VRAM and needs no place in the engine registry's
load / unload rules.
"""

from __future__ import annotations

import importlib.util
import logging
import os
from pathlib import Path

import catalog
import config

log = logging.getLogger(__name__)

MODEL_ID = "lavasr-enhancer"
WEIGHTS_FILE = "enhancer_v2/pytorch_model.bin"

# The crossover sits this far below the source's Nyquist frequency, where the
# source still has its full level, and fades over TRANSITION_HZ.
_CROSSOVER_MARGIN_HZ = 500
_TRANSITION_HZ = 500
# Silence around a piece while it is blended in the frequency domain, so its end
# doesn't wrap around onto its start.
_FFT_PAD = 8192
# Long clips go through the model in pieces so memory stays flat. Each piece is
# processed with this much audio around it, more than the network can see (about
# 0.33 s), so the joins are inaudible. Both are whole numbers of STFT hops.
_CORE_HOPS = 1875        # 20 s
_CONTEXT_HOPS = 64       # 0.68 s


def available() -> bool:
    """Whether the packages it needs are installed (they ship with the runtime)."""
    return all(importlib.util.find_spec(name) for name in ("torch", "torchaudio", "soundfile"))


def weights_path() -> Path | None:
    """The downloaded weights, or None. Never fetches anything."""
    spec = catalog.get(MODEL_ID)
    try:
        from huggingface_hub import hf_hub_download  # noqa: PLC0415

        return Path(
            hf_hub_download(
                repo_id=spec.repo_id,
                filename=WEIGHTS_FILE,
                revision=spec.revision or None,
                cache_dir=str(config.models_dir()),
                local_files_only=True,
            )
        )
    except Exception:  # noqa: BLE001 - not downloaded, or no huggingface_hub
        return None


def ready() -> bool:
    return available() and weights_path() is not None


def load_model(path: Path):
    import torch  # noqa: PLC0415

    from vendor.lavasr import BandwidthExtender  # noqa: PLC0415

    model = BandwidthExtender()
    # weights_only: the file is a pickle, and only tensors may come out of it.
    model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True))
    return model.eval()


def extend_band(model, audio, source_rate: int):
    """Add the missing highs to `audio`: one channel, already resampled to 48 kHz.

    `source_rate` is the rate the audio was made at; it decides where the model
    takes over. Returns a tensor of the same length.
    """
    import torch  # noqa: PLC0415

    from vendor.lavasr import HOP_LENGTH, SAMPLE_RATE  # noqa: PLC0415

    length = audio.shape[-1]
    core = _CORE_HOPS * HOP_LENGTH
    context = _CONTEXT_HOPS * HOP_LENGTH
    crossover = source_rate / 2 - _CROSSOVER_MARGIN_HZ

    # Whole hops, so the model returns every sample; very short clips also need
    # enough of them for the STFT's padding.
    padded = max(-(-length // HOP_LENGTH), 8) * HOP_LENGTH
    audio = torch.nn.functional.pad(audio, (0, padded - length))

    out = torch.empty_like(audio)
    for start in range(0, padded, core):
        left = max(0, start - context)
        right = min(padded, start + core + context)
        piece = audio[left:right]
        predicted = model(piece[None])[0]

        # original below the crossover + model above it, written as a correction
        # to the original so the lows come out exactly as they went in.
        size = piece.shape[-1] + 2 * _FFT_PAD
        hz = torch.fft.rfftfreq(size, 1 / SAMPLE_RATE)
        ramp = ((hz - crossover) / _TRANSITION_HZ + 0.5).clamp(0, 1)
        mask = ramp * ramp * (3 - 2 * ramp)
        change = torch.nn.functional.pad(predicted - piece, (_FFT_PAD, _FFT_PAD))
        change = torch.fft.irfft(torch.fft.rfft(change) * mask, n=size)
        merged = piece + change[_FFT_PAD:-_FFT_PAD]

        keep = min(core, padded - start)
        out[start : start + keep] = merged[start - left : start - left + keep]
    return out[:length]


def enhance_file(path: Path) -> bool:
    """Rewrite the WAV at `path` as enhanced 48 kHz audio.

    False when there is nothing to add (the file already covers the audible
    range). On any failure the file is left exactly as it was.
    """
    import soundfile as sf  # noqa: PLC0415
    import torch  # noqa: PLC0415
    from torchaudio.functional import resample  # noqa: PLC0415

    from vendor.lavasr import SAMPLE_RATE  # noqa: PLC0415

    info = sf.info(str(path))
    if info.samplerate >= 44100:
        return False

    weights = weights_path()
    if weights is None:
        raise FileNotFoundError("the speech enhancer is not downloaded")

    data, rate = sf.read(str(path), dtype="float32", always_2d=True)
    if not len(data):
        return False

    model = load_model(weights)
    with torch.inference_mode():
        channels = [
            extend_band(model, resample(torch.from_numpy(channel.copy()), rate, SAMPLE_RATE), rate)
            for channel in data.T
        ]
    result = torch.stack(channels, dim=1).numpy()

    # The new highs can push a peak that already touched full scale over it.
    peak = float(abs(result).max())
    if peak > 1.0:
        result = result / peak

    partial = path.with_name(f"{path.stem}.enhancing.wav")
    try:
        sf.write(str(partial), result, SAMPLE_RATE, subtype=info.subtype)
        os.replace(partial, path)
    finally:
        partial.unlink(missing_ok=True)
    log.info("enhanced %s: %d Hz to %d Hz", path.name, rate, SAMPLE_RATE)
    return True
