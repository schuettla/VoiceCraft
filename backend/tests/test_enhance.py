"""Checks for speech enhancement (bandwidth extension).

No model weights and no GPU: the network is the real one with random weights,
the engine is a fake. Run from the repo root:

    python backend/tests/test_enhance.py
"""

from __future__ import annotations

import os
import sys
import tempfile
import time
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

_DATA_DIR = Path(tempfile.mkdtemp(prefix="voicecraft-enhance-"))
os.environ["VOICECRAFT_DATA_DIR"] = str(_DATA_DIR)
os.environ["VOICECRAFT_AUTO_PREPARE"] = "0"
os.environ["VOICECRAFT_IDLE_UNLOAD_SECONDS"] = "0"
for _var in ("VOICECRAFT_QWEN_MODEL", "VOICECRAFT_KOKORO_MODEL"):
    os.environ.pop(_var, None)

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
import torch  # noqa: E402

import catalog  # noqa: E402
import config  # noqa: E402
from backends import _REGISTRY  # noqa: E402
from backends.base import SynthesisResult  # noqa: E402
from services import enhance_service, model_service  # noqa: E402
from vendor.lavasr import HOP_LENGTH, BandwidthExtender  # noqa: E402

PASSED = 0
FAILED = 0


def check(label: str, condition: bool, detail: str = "") -> None:
    global PASSED, FAILED
    if condition:
        PASSED += 1
        print(f"  PASS  {label}")
    else:
        FAILED += 1
        print(f"  FAIL  {label} {detail}")


def band_error(a: np.ndarray, b: np.ndarray, low: float, high: float, rate: int = 48000) -> float:
    """Energy of a - b relative to b, between two frequencies, in dB."""
    fa, fb = np.fft.rfft(a), np.fft.rfft(b)
    hz = np.fft.rfftfreq(len(a), 1 / rate)
    band = (hz >= low) & (hz < high)
    return float(10 * np.log10(np.sum(np.abs(fa[band] - fb[band]) ** 2)
                               / (np.sum(np.abs(fb[band]) ** 2) + 1e-20) + 1e-20))


def noise(samples: int) -> torch.Tensor:
    return torch.randn(samples, generator=torch.Generator().manual_seed(1)) * 0.1


# --------------------------------------------------------------------------


def test_catalog() -> None:
    print("catalog: the enhancer entry")
    spec = catalog.get(enhance_service.MODEL_ID)
    check("listed under its own category",
          spec is not None and spec.category == "enhance"
          and "enhance" in [key for key, _ in catalog.CATEGORIES])
    check("pinned to a commit", len(spec.revision) == 40)
    check("fetches only the file the service reads",
          spec.allow_patterns == (enhance_service.WEIGHTS_FILE,))
    check("not a voice engine", spec.engine not in _REGISTRY)

    config.save_settings({"models_dir": str(_DATA_DIR / "hf-cache")})
    root = config.models_dir() / "models--YatharthS--LavaSR"
    check("nothing cached -> not ready", not enhance_service.ready())
    other = root / "snapshots" / "0123" / enhance_service.WEIGHTS_FILE
    other.parent.mkdir(parents=True)
    other.write_bytes(b"x")
    check("another commit doesn't count as downloaded", not model_service.spec_downloaded(spec))
    pinned = root / "snapshots" / spec.revision / enhance_service.WEIGHTS_FILE
    pinned.parent.mkdir(parents=True)
    pinned.write_bytes(b"x")
    check("the pinned commit does", model_service.spec_downloaded(spec))
    check("and the service finds its weights", enhance_service.weights_path() == pinned)
    described = model_service.describe(spec)
    check("the Models page doesn't call its engine missing", described["engine_available"])
    model_service.delete(spec.id)
    check("deleting it removes the files", not root.exists() and not enhance_service.ready())


def test_band() -> None:
    print("extending the band")
    torch.manual_seed(0)
    model = BandwidthExtender().eval()
    with torch.inference_mode():
        for length in (100, 24000, 48001):
            out = enhance_service.extend_band(model, noise(length), 24000)
            check(f"{length} samples in, {length} out", out.shape == (length,), str(out.shape))

        audio = noise(48000 * 3 + 123)
        whole = enhance_service.extend_band(model, audio, 24000)
        core = enhance_service._CORE_HOPS
        enhance_service._CORE_HOPS = 48000 // HOP_LENGTH  # force several pieces
        try:
            pieces = enhance_service.extend_band(model, audio, 24000)
        finally:
            enhance_service._CORE_HOPS = core
        scale = float(whole.abs().max())
        worst = float((whole - pieces).abs().max())
        check("pieces join into the same audio as one pass", worst < 0.01 * scale, f"{worst} of {scale}")

    a, w = audio.numpy(), whole.numpy()
    check("below the crossover the audio is untouched",
          band_error(w, a, 0, 11000) < -40, f"{band_error(w, a, 0, 11000):.1f} dB")
    check("above it the model's output takes over",
          band_error(w, a, 12000, 24000) > -10, f"{band_error(w, a, 12000, 24000):.1f} dB")


def test_file() -> None:
    print("enhancing a file")
    real_load, real_weights = enhance_service.load_model, enhance_service.weights_path
    torch.manual_seed(0)
    model = BandwidthExtender().eval()
    enhance_service.load_model = lambda _path: model
    enhance_service.weights_path = lambda: _DATA_DIR / "unused.bin"
    try:
        path = _DATA_DIR / "take.wav"
        sf.write(str(path), noise(24000).numpy(), 24000, subtype="PCM_16")
        check("a 24 kHz take is rewritten", enhance_service.enhance_file(path))
        info = sf.info(str(path))
        check("as 48 kHz with the same length and sample format",
              info.samplerate == 48000 and info.frames == 48000 and info.subtype == "PCM_16",
              f"{info.samplerate} {info.frames} {info.subtype}")

        before = path.read_bytes()
        check("audio that is already full-band is left alone",
              not enhance_service.enhance_file(path) and path.read_bytes() == before)

        sf.write(str(path), noise(24000).numpy(), 24000)
        before = path.read_bytes()

        def broken(_path):
            raise RuntimeError("bad weights")

        enhance_service.load_model = broken
        try:
            enhance_service.enhance_file(path)
            failed = False
        except RuntimeError:
            failed = True
        check("a failure leaves the original and no scratch file",
              failed and path.read_bytes() == before and not list(_DATA_DIR.glob("*.enhancing.wav")))
    finally:
        enhance_service.load_model, enhance_service.weights_path = real_load, real_weights


class FakeEngine:
    name = "kokoro"
    supports_cloning = False
    optional = False

    def available(self) -> bool:
        return True

    def is_loaded(self) -> bool:
        return False

    def device(self) -> str:
        return "cpu"

    def unload(self) -> None:
        pass

    def synthesize(self, text, voice, out_path):
        out_path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(str(out_path), noise(2400).numpy(), 24000)
        return SynthesisResult(path=out_path, duration_seconds=0.1, device="cpu")


def _generate(client, body: dict) -> dict:
    response = client.post("/api/generations", json=body)
    if response.status_code != 202:
        return {"code": response.status_code, **response.json()}
    row = response.json()
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline and row["status"] not in ("completed", "failed"):
        time.sleep(0.05)
        row = client.get(f"/api/generations/{row['id']}").json()
    return row


def test_generation() -> None:
    print("generations: the enhance switch")
    from fastapi.testclient import TestClient  # noqa: PLC0415

    from app import app  # noqa: PLC0415

    real_ready, real_enhance = enhance_service.ready, enhance_service.enhance_file
    saved = dict(_REGISTRY)
    _REGISTRY["kokoro"] = FakeEngine()
    calls: list[Path] = []
    try:
        with TestClient(app) as client:
            voice = client.post(
                "/api/profiles", data={"name": "Ann", "engine": "kokoro", "preset_voice": "af_heart"}
            ).json()
            body = {"profile_id": voice["id"], "text": "Hello."}

            enhance_service.ready = lambda: False
            refused = _generate(client, {**body, "enhance": True})
            check("asking for it without the download is refused (409)",
                  refused.get("code") == 409 and "Models page" in refused.get("detail", ""), str(refused))

            enhance_service.ready = lambda: True
            enhance_service.enhance_file = lambda path: calls.append(path) or True
            row = _generate(client, body)
            check("off by default", row["status"] == "completed" and not calls, str(row))
            row = _generate(client, {**body, "enhance": True, "output_format": "mp3"})
            check("runs on the WAV before the format conversion",
                  row["status"] == "completed" and len(calls) == 1 and calls[0].name.endswith(".raw.wav"),
                  f"{row} {calls}")
            check("and is recorded with the take", row["params"].get("enhance") is True, str(row["params"]))

            def broken(_path):
                raise RuntimeError("out of memory")

            enhance_service.enhance_file = broken
            row = _generate(client, {**body, "enhance": True})
            check("a failed enhancement keeps the take and says so",
                  row["status"] == "completed" and "out of memory" in (row["warning"] or "")
                  and Path(row["audio_path"]).is_file(), str(row))
    finally:
        enhance_service.ready, enhance_service.enhance_file = real_ready, real_enhance
        _REGISTRY.clear()
        _REGISTRY.update(saved)


def main() -> int:
    config.ensure_dirs()
    test_catalog()
    test_band()
    test_file()
    test_generation()
    print(f"\n{PASSED} passed, {FAILED} failed  (data dir: {_DATA_DIR})")
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
