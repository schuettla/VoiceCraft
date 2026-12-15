"""Checks for the Transcribe section (plans/transcribe.md).

No model weights, no GPU: Whisper, Parakeet, the voice detector and the speech
engine are replaced by fakes, and the Hugging Face cache is a folder of tiny
files. ffmpeg and soxr are real. A recording is a file written here the way the
desktop shell writes it. Run from the repo root:

    python backend/tests/test_transcribe.py
"""

from __future__ import annotations

import io
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

_DATA_DIR = Path(tempfile.mkdtemp(prefix="voicecraft-transcribe-"))
os.environ["VOICECRAFT_DATA_DIR"] = str(_DATA_DIR)
os.environ["VOICECRAFT_AUTO_PREPARE"] = "0"
os.environ["VOICECRAFT_IDLE_UNLOAD_SECONDS"] = "0"

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

import catalog  # noqa: E402
import config  # noqa: E402
from app import create_app  # noqa: E402
from backends import _REGISTRY, unload_all, unload_except  # noqa: E402
from backends.base import SynthesisResult, Transcription, TranscriptLine  # noqa: E402
from backends.parakeet_backend import ParakeetBackend, words  # noqa: E402
from backends.whisper_backend import UnreadableAudio, _decode  # noqa: E402
from database.models import Transcript  # noqa: E402
from database.session import session_scope  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from services import generation_service, live_service, transcribe_service  # noqa: E402
from utils.segmenter import CHUNK, Segmenter  # noqa: E402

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


# --------------------------------------------------------------------------
# Fakes
# --------------------------------------------------------------------------


def line(start: float, end: float, text: str) -> TranscriptLine:
    words = text.split()
    step = (end - start) / len(words)
    return TranscriptLine(
        start, end, text,
        [[round(start + i * step, 3), round(start + (i + 1) * step, 3), f" {w}"]
         for i, w in enumerate(words)],
    )


DEFAULT_LINES = [
    line(0.0, 1.5, "Über den Wolken."),
    line(1.5, 3.0, "Die Freiheit ist grenzenlos, über alle Maßen."),
    line(3661.25, 3662.0, "Much later <b> & done."),
]


class FakeWhisper:
    name = "whisper"
    kind = "transcribe"
    optional = True

    def __init__(self) -> None:
        self.installed = True
        self.lines = DEFAULT_LINES
        self.fail: str | None = None
        self.loaded = False
        self.calls = 0
        # A test clears `gate` to hold the job after its first line.
        self.gate = threading.Event()
        self.gate.set()
        self.first_line = threading.Event()

    def available(self):
        return self.installed

    def is_loaded(self):
        return self.loaded

    def device(self):
        return "cpu" if self.loaded else None

    def load(self):
        self.loaded = True

    def unload(self):
        self.loaded = False

    def transcribe(self, path: Path) -> Transcription:
        self.load()
        self.calls += 1
        if self.fail:
            raise RuntimeError(self.fail)

        def produce():
            for index, item in enumerate(self.lines):
                if index == 1:
                    self.first_line.set()
                    self.gate.wait(20)
                yield item

        return Transcription(duration_seconds=3700.0, lines=produce(), language="de")


class FakeSpeech:
    name = "kokoro"
    optional = False
    supports_cloning = False

    def __init__(self) -> None:
        self.loaded = False

    def available(self):
        return True

    def is_loaded(self):
        return self.loaded

    def device(self):
        return "cpu"

    def unload(self):
        self.loaded = False

    def synthesize(self, text, voice, out_path):
        self.loaded = True
        sf.write(out_path, np.zeros(2400, dtype="float32"), 24000)
        return SynthesisResult(path=out_path, duration_seconds=0.1, device="cpu")


class FakeParakeet(ParakeetBackend):
    """The real lifecycle (holding, unload, idle), without the model. A line says
    how loud its sound was, so it is the same however often it is heard."""

    def __init__(self) -> None:
        super().__init__()
        self.installed = True

    def available(self):
        return self.installed

    def load(self):
        if self._model is None:
            self._model = object()

    def recognize(self, samples):
        self.load()
        level = round(float(np.abs(samples).max()) * 10)
        return f"line {level}", [(0.1, 0.4, " line"), (0.4, 0.8, f" {level}")]


class FakeVad:
    def __call__(self, chunk):
        return 1.0 if float(np.abs(chunk).max()) > 0.05 else 0.0


class Recording:
    """What the desktop shell writes: raw samples beside a description. A meeting
    has two channels, at different rates as real devices do; the shell pads the
    loopback, so they always have the same length (`moment` keeps them so)."""

    RATE = 48000
    RATES = {"mic": 48000, "system": 44100}
    count = 0

    def __init__(self, live_text: bool = True, dictation: bool = False,
                 channels: tuple[str, ...] = ("mic",)) -> None:
        Recording.count += 1
        self.dictation = dictation
        self.channels = channels
        self.id = f"{Recording.count:032x}"
        self.folder = recording_dir(self.id)
        self.folder.mkdir(parents=True)
        self.live_text = live_text
        self.counts = {channel: 0 for channel in channels}
        for channel in channels:
            (self.folder / f"{channel}.pcm").touch()
        self.describe("recording")

    @property
    def samples(self) -> int:
        return self.counts[self.channels[0]]

    def describe(self, state: str) -> None:
        source = "both" if len(self.channels) > 1 else self.channels[0]
        meta = {
            "version": 2, "source": source, "state": state, "live_text": self.live_text,
            **({"dictation": True} if self.dictation else {}),
            "started_at": 1_800_000_000_000 + Recording.count,
            "channels": {
                channel: {"rate": self.RATES[channel], "device": "test",
                          "bytes": self.counts[channel] * 2 if state == "stopped" else None}
                for channel in self.channels
            },
        }
        draft = self.folder / "meta.tmp"
        draft.write_text(json.dumps(meta), encoding="utf-8")
        os.replace(draft, self.folder / "meta.json")

    def add(self, seconds: float, loudness: float = 0.0, channel: str = "mic") -> None:
        rate = self.RATES[channel]
        at = np.arange(int(seconds * rate)) / rate
        sound = (np.sin(2 * np.pi * 200 * at) * loudness * 32767).astype("<i2")
        with (self.folder / f"{channel}.pcm").open("ab") as target:
            target.write(sound.tobytes())
        self.counts[channel] += len(sound)

    def moment(self, seconds: float, mic: float = 0.0, system: float = 0.0) -> None:
        """Both channels for the same stretch of time."""
        self.add(seconds, mic, "mic")
        self.add(seconds, system, "system")

    def say(self, loudness: float, seconds: float = 1.0, pause: float = 1.0) -> None:
        self.add(seconds, loudness)
        self.add(pause)

    def stop(self) -> None:
        self.describe("stopped")

    @property
    def seconds(self) -> float:
        return self.samples / self.RATES[self.channels[0]]


def follow(client, recording: Recording, title: str = "Note"):
    return client.post("/api/transcripts/live", json={"recording_id": recording.id, "title": title})


def texts(client, transcript_id: str) -> list[str]:
    rows = client.get(f"/api/transcripts/{transcript_id}").json()["segments"]
    return [row["text"] for row in rows]


def fake_weights(model_id: str = "whisper-large-v3-turbo") -> None:
    cache = _DATA_DIR / "hf-cache"
    spec = catalog.get(model_id)
    root = cache / f"models--{spec.repo_id.replace('/', '--')}"
    for name in (p.replace("*", "json") for p in spec.allow_patterns):
        path = root / "snapshots" / "abc123" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * 16)


def make_media(path: Path, *, video: bool = False) -> Path:
    command = [config.FFMPEG, "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=2"]
    if video:
        command += ["-f", "lavfi", "-i", "color=size=64x64:rate=5:duration=2",
                    "-c:v", "mpeg4", "-c:a", "aac", "-shortest"]
    subprocess.run([*command, str(path)], check=True, capture_output=True)
    return path


def upload(client: TestClient, path: Path, name: str | None = None):
    with path.open("rb") as handle:
        return client.post("/api/transcripts", files={"file": (name or path.name, handle)})


def wait(client: TestClient, transcript_id: str, *statuses: str, seconds: float = 20) -> dict:
    statuses = statuses or ("completed", "failed", "cancelled")
    deadline = time.monotonic() + seconds
    while True:
        row = client.get(f"/api/transcripts/{transcript_id}").json()
        if row.get("status") in statuses or time.monotonic() > deadline:
            return row
        time.sleep(0.05)


def wait_until(condition, seconds: float = 20) -> bool:
    deadline = time.monotonic() + seconds
    while not condition():
        if time.monotonic() > deadline:
            return False
        time.sleep(0.05)
    return True


def recording_dir(transcript_id: str) -> Path:
    return config.RECORDINGS_DIR / transcript_id


SRT_CUE = re.compile(r"(\d+)\n(\d\d:\d\d:\d\d,\d{3}) --> (\d\d:\d\d:\d\d,\d{3})\n([^\n]+)\n?")


# --------------------------------------------------------------------------
# Checks
# --------------------------------------------------------------------------


def test_engine(client, whisper, clip: Path) -> None:
    print("engine: install and download state")
    # An empty cache first: the machine's real one may well hold the model.
    config.save_settings({"models_dir": str(_DATA_DIR / "hf-cache")})
    engine = client.get("/api/transcripts/engine").json()
    check("installed but not downloaded", engine["installed"] and not engine["ready"]
          and not engine["model_downloaded"], str(engine))
    response = upload(client, clip)
    check("an upload without weights is refused (409)", response.status_code == 409, response.text)

    fake_weights()
    whisper.installed = False
    response = upload(client, clip)
    check("an upload without the engine is refused (409)",
          response.status_code == 409 and "install" in response.json()["detail"].lower(), response.text)
    check("no folder is left behind", not any(config.RECORDINGS_DIR.iterdir()))

    whisper.installed = True
    engine = client.get("/api/transcripts/engine").json()
    check("ready once both are there", engine["ready"], str(engine))
    models = client.get("/api/models").json()["models"]
    mine = next(m for m in models if m["id"] == "whisper-large-v3-turbo")
    check("the Models page reports it available and downloaded",
          mine["engine_available"] and mine["downloaded"] and mine["category"] == "transcribe", str(mine))
    health = client.get("/api/health").json()
    check("health lists it as an optional engine",
          any(e["name"] == "whisper" and e["optional"] for e in health["engines"]))


def test_transcribe(client, whisper, clip: Path) -> str:
    print("files: upload to finished transcript")
    response = upload(client, clip, "..\\..\\Weekly call.mp3")
    check("upload accepted", response.status_code == 201, response.text)
    created = response.json()
    row = wait(client, created["id"])
    check("it completes", row["status"] == "completed", str(row))
    check("title comes from the file name, without the path", row["title"] == "Weekly call", row["title"])
    check("the audio is inside the transcript's own folder",
          Path(row["audio_path"]).parent == recording_dir(row["id"]), row["audio_path"])
    check("language, duration and model are recorded",
          row["language"] == "de" and row["duration_seconds"] == 3700.0
          and row["model_id"] == "whisper-large-v3-turbo", str(row))
    check("all lines, in order", [s["text"] for s in row["segments"]] == [l.text for l in DEFAULT_LINES])
    check("word times are kept", row["segments"][0]["words"][0] == [0.0, 0.5, " Über"],
          str(row["segments"][0]["words"]))
    ids = [s["id"] for s in row["segments"]]
    after = client.get(f"/api/transcripts/{row['id']}?after={ids[0]}").json()
    check("?after= returns only newer lines", [s["id"] for s in after["segments"]] == ids[1:])
    played = client.get("/api/files", params={"path": row["audio_path"]})
    check("the audio can be played back", played.status_code == 200
          and played.headers["content-type"] == "audio/mpeg", played.text[:100])
    listed = client.get("/api/transcripts").json()
    check("listed with a preview line", listed[0]["id"] == row["id"]
          and listed[0]["snippet"] == "Über den Wolken.", str(listed[0]))
    return row["id"]


def test_export(client, transcript_id: str) -> None:
    print("export")
    base = f"/api/transcripts/{transcript_id}/export"
    srt = client.get(f"{base}?format=srt")
    cues = SRT_CUE.findall(srt.text)
    check("SRT: numbered cues with comma timestamps",
          [c[0] for c in cues] == ["1", "2", "3"], srt.text)
    check("SRT: hours carry over", cues[2][1:3] == ("01:01:01,250", "01:01:02,000"), str(cues[2]))
    check("SRT: nothing but cues", "\n".join(SRT_CUE.sub("", srt.text).split()) == "", srt.text)
    check("SRT is served as a download",
          'filename="Weekly-call.srt"' in srt.headers["content-disposition"])
    vtt = client.get(f"{base}?format=vtt").text
    check("VTT: header, dot timestamps, escaped text",
          vtt.startswith("WEBVTT\n\n") and "01:01:01.250 --> 01:01:02.000" in vtt
          and "&lt;b&gt; &amp; done." in vtt, vtt)
    txt = client.get(f"{base}?format=txt").text
    check("TXT: one line each", txt.splitlines() == [l.text for l in DEFAULT_LINES], txt)
    md = client.get(f"{base}?format=md").text
    check("Markdown: heading and times",
          md.startswith("# Weekly call\n") and "**1:01:01** Much later" in md, md)
    data = json.loads(client.get(f"{base}?format=json").text)
    check("JSON: segments with words", len(data["segments"]) == 3 and data["segments"][0]["words"])
    check("an unknown format is refused", client.get(f"{base}?format=docx").status_code == 422)
    saved = client.post(f"{base}?format=srt").json()
    path = Path(saved["path"])
    check("POST writes the file beside the recording",
          path.parent == recording_dir(transcript_id) and path.read_text(encoding="utf-8") == srt.text,
          str(saved))


def test_search_and_edit(client, transcript_id: str) -> None:
    print("search and editing")

    def found(query: str) -> list[str]:
        return [t["id"] for t in client.get("/api/transcripts", params={"q": query}).json()]

    check("search finds text regardless of umlaut case", found("ÜBER DEN") == [transcript_id])
    check("search finds the title", found("weekly") == [transcript_id])
    check("% is not a wildcard", found("%") == [] and found("_") == [])
    check("no match, no result", found("nothing here") == [])
    snippet = client.get("/api/transcripts", params={"q": "freiheit"}).json()[0]["snippet"]
    check("the preview is the matching line", snippet.startswith("Die Freiheit"), snippet)

    row = client.get(f"/api/transcripts/{transcript_id}").json()
    first = row["segments"][0]
    url = f"/api/transcripts/{transcript_id}/segments/{first['id']}"
    edited = client.patch(url, json={"text": "  Über den\n\nWolken, hoch. "}).json()
    check("an edit is saved on one line", edited["text"] == "Über den Wolken, hoch.", str(edited))
    check("an edited line has no word times", edited["edited"] and edited["words"] is None)
    check("the transcript says it was edited",
          client.get(f"/api/transcripts/{transcript_id}").json()["edited"])
    other = client.patch(f"/api/transcripts/{transcript_id}/segments/999999", json={"text": "x"})
    check("an unknown line is 404", other.status_code == 404)

    reply = client.post(f"/api/transcripts/{transcript_id}/replace",
                        json={"find": "über", "replace": r"unter\1"}).json()
    texts = [s["text"] for s in reply["transcript"]["segments"]]
    check("replace counts every hit, ignoring case",
          reply["replaced"] == 2 and texts[0].startswith(r"unter\1 den"), f"{reply['replaced']} {texts}")
    reply = client.post(f"/api/transcripts/{transcript_id}/replace",
                        json={"find": "die", "replace": "X", "match_case": True}).json()
    check("match case leaves 'Die' alone", reply["replaced"] == 0, str(reply["replaced"]))

    renamed = client.patch(f"/api/transcripts/{transcript_id}", json={"title": " New   name "}).json()
    check("rename", renamed["title"] == "New name", renamed["title"])


def test_retranscribe(client, whisper, transcript_id: str) -> None:
    print("transcribe again")
    before = client.get(f"/api/transcripts/{transcript_id}").json()
    response = client.post(f"/api/transcripts/{transcript_id}/retranscribe")
    check("accepted", response.status_code == 202, response.text)
    row = wait(client, transcript_id)
    check("lines are replaced, edits gone",
          row["status"] == "completed" and not row["edited"]
          and [s["text"] for s in row["segments"]] == [l.text for l in DEFAULT_LINES], str(row)[:300])
    check("line ids are not reused",
          min(s["id"] for s in row["segments"]) > max(s["id"] for s in before["segments"]))

    print("transcribe again: the old text stays until the new one is complete")
    url = f"/api/transcripts/{transcript_id}"
    first = row["segments"][0]["id"]
    client.patch(f"{url}/segments/{first}", json={"text": "My own words."})
    before = client.get(url).json()
    unchanged = lambda row: row["segments"] == before["segments"] and row["edited"]

    whisper.fail = "boom"
    client.post(f"{url}/retranscribe")
    row = wait(client, transcript_id)
    check("a failed run leaves the text, and says so",
          unchanged(row) and row["status"] == "completed" and "boom" in (row["warning"] or ""), str(row)[:300])
    whisper.fail = None

    whisper.lines = []
    client.post(f"{url}/retranscribe")
    row = wait(client, transcript_id)
    check("so does one that hears nothing", unchanged(row) and row["warning"], str(row)[:300])
    whisper.lines = DEFAULT_LINES

    whisper.gate.clear()
    whisper.first_line.clear()
    client.post(f"{url}/retranscribe")
    whisper.first_line.wait(20)
    row = client.get(url).json()
    check("the old lines show while it runs", row["status"] == "processing" and unchanged(row), str(row)[:300])
    check("they can't be changed meanwhile (409)",
          client.patch(f"{url}/segments/{first}", json={"text": "x"}).status_code == 409
          and client.post(f"{url}/replace", json={"find": "a"}).status_code == 409)
    client.post(f"{url}/cancel")
    whisper.gate.set()
    row = wait(client, transcript_id)
    check("a cancelled run leaves everything as it was",
          unchanged(row) and row["status"] == "completed" and row["model_id"] == before["model_id"], str(row)[:300])

    whisper.gate.clear()
    whisper.first_line.clear()
    blocker = upload(client, _DATA_DIR / "call.mp3").json()["id"]
    whisper.first_line.wait(20)
    client.post(f"{url}/retranscribe")
    row = client.post(f"{url}/cancel").json()
    check("cancelled while waiting, too", unchanged(row) and row["status"] == "completed", str(row)[:300])
    whisper.gate.set()
    wait(client, blocker)
    client.delete(f"/api/transcripts/{blocker}")
    check("and it can be changed again",
          client.patch(f"{url}/segments/{first}", json={"text": "Mine."}).status_code == 200)
    client.post(f"{url}/retranscribe")
    row = wait(client, transcript_id)
    check("a run that completes replaces the text",
          [s["text"] for s in row["segments"]] == [l.text for l in DEFAULT_LINES] and not row["warning"])


def test_queue_and_cancel(client, whisper, clip: Path) -> None:
    print("queue: one job at a time, cancel")
    profile = client.post("/api/profiles", data={
        "name": "Preset", "engine": "kokoro", "language": "en", "preset_voice": "af_heart"})
    check("preset profile for the TTS job", profile.status_code == 201, profile.text)

    whisper.gate.clear()
    whisper.first_line.clear()
    running = upload(client, clip).json()
    check("the running job is at work", whisper.first_line.wait(20))
    state = client.get(f"/api/transcripts/{running['id']}").json()
    check("lines are saved while it runs",
          state["status"] == "processing" and len(state["segments"]) == 1, str(state)[:300])
    check("progress is reported", state["progress"] is not None, str(state["progress"]))
    check("health names the running transcript",
          client.get("/api/health").json()["transcribing"] == running["id"])

    waiting = upload(client, clip).json()
    speech = client.post("/api/generations", json={
        "profile_id": profile.json()["id"], "text": "Hello.", "output_format": "wav"}).json()
    check("a TTS job queued meanwhile waits",
          client.get(f"/api/generations/{speech['id']}").json()["status"] == "queued")
    cancelled = client.post(f"/api/transcripts/{waiting['id']}/cancel").json()
    check("a waiting transcription is cancelled at once", cancelled["status"] == "cancelled", str(cancelled))
    response = client.post(f"/api/transcripts/{running['id']}/retranscribe")
    check("a running one can't be started again (409)", response.status_code == 409, response.text)

    calls = whisper.calls
    client.post(f"/api/transcripts/{running['id']}/cancel")
    whisper.gate.set()
    row = wait(client, running["id"])
    check("a running transcription stops between lines, keeping what it has",
          row["status"] == "cancelled" and len(row["segments"]) == 1, str(row)[:300])
    check("the queued TTS job then runs",
          wait_until(lambda: client.get(f"/api/generations/{speech['id']}").json()["status"] == "completed"),
          str(client.get(f"/api/generations/{speech['id']}").json()))
    check("the cancelled one never reached the engine", whisper.calls == calls)
    check("the TTS job unloaded Whisper to make room", not whisper.loaded)

    whisper.load()
    check("unload_except drops it for another engine",
          unload_except("kokoro") == ["whisper"] and not whisper.loaded)

    print("delete")
    whisper.gate.clear()
    whisper.first_line.clear()
    doomed = upload(client, clip).json()
    whisper.first_line.wait(20)
    check("delete while running", client.delete(f"/api/transcripts/{doomed['id']}").status_code == 204)
    whisper.gate.set()
    check("the text and the audio are gone",
          wait_until(lambda: transcribe_service.running_id() is None)
          and client.get(f"/api/transcripts/{doomed['id']}").status_code == 404
          and not recording_dir(doomed["id"]).exists())
    check("delete a finished one", client.delete(f"/api/transcripts/{row['id']}").status_code == 204
          and not recording_dir(row["id"]).exists())


def test_media(client, whisper, clip: Path) -> None:
    print("video, silence, errors, existing clips")
    movie = make_media(_DATA_DIR / "talk.mp4", video=True)
    row = wait(client, upload(client, movie).json()["id"])
    check("an MP4 completes", row["status"] == "completed", str(row)[:300])
    check("its sound is extracted and the video dropped",
          row["audio_path"].endswith("audio.mp3") and Path(row["audio_path"]).is_file()
          and not (recording_dir(row["id"]) / "source.mp4").exists(), str(row["audio_path"]))

    whisper.fail = "boom"
    failed = wait(client, upload(client, movie).json()["id"])
    check("a failure is recorded with its reason",
          failed["status"] == "failed" and "boom" in failed["error"], str(failed))
    check("the original is kept for another try", failed["audio_path"].endswith("source.mp4"))
    whisper.fail = None

    whisper.lines = []
    silent = wait(client, upload(client, clip).json()["id"])
    check("silence completes with no lines", silent["status"] == "completed" and not silent["segments"])
    whisper.lines = DEFAULT_LINES

    config.save_settings({"preferences": {"keep_transcript_audio": False}})
    dropped = wait(client, upload(client, clip).json()["id"])
    check("audio is discarded when not to be kept",
          dropped["audio_path"] is None
          and not (recording_dir(dropped["id"]) / "source.mp3").exists(), str(dropped["audio_path"]))
    response = client.post(f"/api/transcripts/{dropped['id']}/retranscribe")
    check("…and it can't be transcribed again", response.status_code == 400, response.text)
    config.save_settings({"preferences": {}})

    asset = client.post("/api/edit/assets", data={"name": "Jingle", "kind": "clip"},
                        files={"file": ("jingle.mp3", clip.read_bytes())}).json()
    made = client.post("/api/transcripts", data={"asset_id": asset["id"]})
    check("from an asset", made.status_code == 201 and made.json()["title"] == "Jingle", made.text)
    row = wait(client, made.json()["id"])
    check("it works on its own copy", Path(row["audio_path"]).parent == recording_dir(row["id"]))
    check("an unknown generation is refused",
          client.post("/api/transcripts", data={"generation_id": "nope"}).status_code == 400)
    check("nothing at all is refused", client.post("/api/transcripts").status_code == 400)
    empty = client.post("/api/transcripts", files={"file": ("empty.mp3", b"")})
    check("an empty file is refused", empty.status_code == 400, empty.text)

    settings = client.get("/api/settings").json()
    storage = next(d for d in settings["directories"] if d["key"] == "recordings")
    check("Settings counts the recordings, subfolders included", storage["files"] > 0, str(storage))
    client.post("/api/settings/cleanup")
    check("cleanup leaves recordings alone", Path(row["audio_path"]).is_file())


def test_decoding() -> None:
    """The real decoder (faster-whisper's own breaks with the pinned `av`)."""
    print("decoding")
    movie = make_media(_DATA_DIR / "decode.mp4", video=True)
    samples = _decode(movie)
    check("a video decodes to 16 kHz mono floats",
          samples.dtype == np.float32 and abs(len(samples) / 16000 - 2.0) < 0.15
          and 0.05 < float(np.abs(samples).max()) <= 1.0, f"{len(samples)} {samples.dtype}")
    junk = _DATA_DIR / "junk.mp3"
    junk.write_bytes(b"not audio at all" * 100)
    try:
        _decode(junk)
    except UnreadableAudio as exc:
        check("a file with no sound says so", "No sound" in str(exc))
    else:
        check("a file with no sound says so", False, "no error")


def test_stale() -> None:
    print("restart")
    with session_scope() as session:
        session.add(Transcript(id="f" * 32, title="stuck", status="processing"))
    transcribe_service.reset_stale_jobs()
    with session_scope() as session:
        row = session.get(Transcript, "f" * 32)
        check("an interrupted job is marked failed",
              row.status == "failed" and "Interrupted" in row.error)


def test_segmenter() -> None:
    print("live: cutting speech into lines")

    def run(levels: list[float], start: int = 0):
        chances = iter(levels)
        segmenter = Segmenter(lambda _chunk: next(chances), start=start)
        done = segmenter.feed(np.zeros(len(levels) * CHUNK, dtype="float32"))
        return segmenter, done

    second = round(16000 / CHUNK)
    segmenter, done = run([0.0] * second + [0.9] * second + [0.0] * second)
    check("a pause ends a line", len(done) == 1 and segmenter.open is None, str(len(done)))
    check("it starts a little before the first sound",
          0.6 < done[0].start / 16000 < 1.0, str(done[0].start / 16000))
    check("it ends where the speech did, not after the pause",
          2.0 < done[0].end / 16000 < 2.3, str(done[0].end / 16000))
    _, later = run([0.9] * second + [0.0] * second, start=32000)
    check("times count from where reading resumed", later[0].start == 32000, str(later[0].start))

    speech = [0.9] * (20 * second)
    speech[13 * second] = 0.4  # a breath
    segmenter, done = run(speech)
    head = done[0]
    check("a long line is cut where it is quietest",
          len(done) == 1 and abs(head.length / 16000 - 13) < 0.1, str(head.length / 16000))
    check("what follows the cut is the next line, with nothing lost",
          segmenter.open is not None and segmenter.open.start == head.start + head.length)
    last = segmenter.flush()
    check("stopping finishes the open line",
          len(last) == 1 and segmenter.open is None
          and last[0].start + last[0].length == len(speech) * CHUNK)

    class Result:
        tokens = [" Gu", "ten", " Tag", "."]
        timestamps = [0.1, 0.3, 0.6, 0.9]
        end_timestamps = [0.3, 0.6, 0.9, 1.0]

    check("word pieces are joined into words, times from their starts",
          words(Result(), 2.0) == [(0.1, 0.6, " Guten"), (0.6, 1.0, " Tag.")], str(words(Result(), 2.0)))


def test_live(client, parakeet: FakeParakeet) -> None:
    print("live: a recording turns into lines")
    fake_weights("parakeet-tdt-0.6b-v3")
    status = client.get("/api/transcripts/engine?name=parakeet").json()
    check("live text is ready once installed and downloaded", status["ready"], str(status))
    mine = next(m for m in client.get("/api/models").json()["models"] if m["engine"] == "parakeet")
    check("the Models page reports it available", mine["engine_available"] and mine["downloaded"])

    recording = Recording()
    response = follow(client, recording, "  Note   12:40 ")
    check("following starts", response.status_code == 200, response.text)
    row = response.json()
    check("it is a microphone recording, being read",
          row["id"] == recording.id and row["source"] == "mic" and row["status"] == "recording"
          and row["live"] and row["title"] == "Note 12:40", str(row))
    check("asking again changes nothing", follow(client, recording).json()["title"] == "Note 12:40"
          and len(live_service._sessions) == 1)

    recording.say(0.2)
    check("a finished sentence is a line", wait_until(lambda: texts(client, recording.id) == ["line 2"]),
          str(texts(client, recording.id)))
    recording.add(1.5, 0.3)
    detail = lambda: client.get(f"/api/transcripts/{recording.id}").json()
    check("the sentence being spoken shows as partial text",
          wait_until(lambda: detail()["partials"] == [{"channel": None, "text": "line 3"}]),
          str(detail()["partials"]))
    check("it is not a line yet", texts(client, recording.id) == ["line 2"])
    check("it can't be transcribed again while recording (409)",
          client.post(f"/api/transcripts/{recording.id}/retranscribe").status_code == 409)
    recording.add(1.0)
    check("then it becomes one", wait_until(lambda: texts(client, recording.id) == ["line 2", "line 3"])
          and wait_until(lambda: detail()["partials"] == []))
    recording.add(0.8, 0.4)  # still speaking when stopped
    recording.stop()
    row = wait(client, recording.id)
    check("stopping completes it", row["status"] == "completed" and not row["live"], str(row)[:300])
    check("the last words are not lost", [s["text"] for s in row["segments"]] == ["line 2", "line 3", "line 4"])
    first, last = row["segments"][0], row["segments"][-1]
    check("line times follow the audio",
          first["start"] < 0.1 and 1.0 < first["end"] < 1.4 and 4.0 < last["start"] < 4.6, f"{first} {last}")
    check("word times are on the same clock",
          last["words"][0] == [round(last["start"] + 0.1, 3), round(last["start"] + 0.4, 3), " line"],
          str(last["words"]))
    check("length and model are recorded",
          abs(row["duration_seconds"] - recording.seconds) < 0.01
          and row["model_id"] == "parakeet-tdt-0.6b-v3", str(row)[:300])
    audio_file = Path(row["audio_path"])
    check("the audio is kept as FLAC, the raw files are gone",
          audio_file.name == "audio.flac" and audio_file.is_file()
          and not (recording.folder / "mic.pcm").exists() and not (recording.folder / "meta.json").exists())
    info = sf.info(audio_file)
    check("with every sample", info.frames == recording.samples and info.samplerate == 48000,
          f"{info.frames} {recording.samples}")

    print("live: the backend restarts mid-recording")
    recording = Recording()
    follow(client, recording)
    recording.say(0.2)
    wait_until(lambda: texts(client, recording.id) == ["line 2"])
    live_service.shutdown()
    state = client.get(f"/api/transcripts/{recording.id}").json()
    check("it stays unfinished", state["status"] == "recording" and not state["live"], str(state)[:200])
    recording.say(0.3)  # recorded while the backend was away
    follow(client, recording)
    recording.say(0.4)
    recording.stop()
    row = wait(client, recording.id)
    check("every sentence once: none lost, none twice",
          row["status"] == "completed" and [s["text"] for s in row["segments"]] == ["line 2", "line 3", "line 4"],
          str([s["text"] for s in row["segments"]]))

    print("live: record now, transcribe after")
    recording = Recording(live_text=False)
    follow(client, recording)
    recording.say(0.2)
    time.sleep(0.6)
    check("no live lines", texts(client, recording.id) == [])
    recording.stop()
    client.post(f"/api/transcripts/{recording.id}/stop")
    row = wait(client, recording.id)
    check("Whisper takes it over",
          row["status"] == "completed" and row["model_id"] == "whisper-large-v3-turbo"
          and len(row["segments"]) == len(DEFAULT_LINES), str(row)[:300])

    print("live: recordings the app didn't finish")
    stopped, cut_off = Recording(), Recording()
    for item in (stopped, cut_off):
        item.say(0.2)
    stopped.stop()
    live_service.adopt_recordings()
    row = wait(client, stopped.id)
    check("a stopped one is finished at start-up", row["status"] == "completed" and row["title"] == "Recording",
          str(row)[:200])
    state = client.get(f"/api/transcripts/{cut_off.id}").json()
    check("a cut-off one is listed, waiting to be recovered",
          state["status"] == "recording" and not state["live"], str(state)[:200])
    check("recover finishes it",
          client.post(f"/api/transcripts/{cut_off.id}/stop").status_code == 202)
    row = wait(client, cut_off.id)
    check("with its text and audio",
          row["status"] == "completed" and [s["text"] for s in row["segments"]] == ["line 2"]
          and Path(row["audio_path"]).is_file(), str(row)[:300])

    print("live: settings, problems, delete")
    config.save_settings({"preferences": {"keep_transcript_audio": False}})
    recording = Recording()
    follow(client, recording)
    recording.say(0.2)
    recording.stop()
    row = wait(client, recording.id)
    check("audio is discarded when not to be kept",
          row["audio_path"] is None and not list(recording.folder.glob("audio.*")), str(row)[:200])
    config.save_settings({"preferences": {}})

    parakeet.installed = False
    recording = Recording()
    follow(client, recording)
    recording.say(0.2)
    recording.stop()
    row = wait(client, recording.id)
    check("without Parakeet the audio is still kept, and it says why there is no text",
          row["status"] == "failed" and "Parakeet" in row["error"] and Path(row["audio_path"]).is_file(),
          str(row)[:300])
    parakeet.installed = True

    empty = Recording()
    follow(client, empty)
    empty.stop()
    row = wait(client, empty.id)
    check("an empty recording completes with nothing",
          row["status"] == "completed" and row["audio_path"] is None and not row["segments"], str(row)[:200])

    doomed = Recording()
    follow(client, doomed)
    doomed.say(0.2)
    check("delete while recording", client.delete(f"/api/transcripts/{doomed.id}").status_code == 204)
    check("the thread and the files are gone",
          not live_service.is_live(doomed.id) and not doomed.folder.exists())

    for bad in ("../../etc", "A" * 32, "1" * 31):
        response = client.post("/api/transcripts/live", json={"recording_id": bad})
        check(f"a bad recording id is refused ({bad[:8]})", response.status_code == 422, response.text)
    response = client.post("/api/transcripts/live", json={"recording_id": "d" * 32})
    check("an unknown recording is refused", response.status_code == 400, response.text)


def lines_of(client, transcript_id: str) -> list[tuple[str | None, str]]:
    rows = client.get(f"/api/transcripts/{transcript_id}").json()["segments"]
    return [(row["channel"], row["text"]) for row in rows]


def test_meeting(client, whisper, parakeet: FakeParakeet) -> None:
    print("meeting: microphone and system audio, one transcript")
    detail = lambda recording: client.get(f"/api/transcripts/{recording.id}").json()

    recording = Recording(channels=("mic", "system"))
    row = follow(client, recording, "Weekly call").json()
    check("it is a meeting, being read", row["source"] == "both" and row["live"], str(row))
    recording.moment(1.0, mic=0.2)       # Me, at 0 s
    recording.moment(1.0)
    recording.moment(1.0, system=0.3)    # Others, at 2 s
    recording.moment(1.0)
    check("each line carries who said it, in the order of the clock",
          wait_until(lambda: lines_of(client, recording.id) == [("me", "line 2"), ("others", "line 3")]),
          str(lines_of(client, recording.id)))
    # Both at once: two sentences are in progress, one per channel.
    recording.moment(2.0, mic=0.4, system=0.5)
    check("both channels show their greyed text",
          wait_until(lambda: {(p["channel"], p["text"]) for p in detail(recording)["partials"]}
                     == {("me", "line 4"), ("others", "line 5")}),
          str(detail(recording)["partials"]))
    recording.moment(1.0)
    check("and then both become lines, listed by start time",
          wait_until(lambda: len(lines_of(client, recording.id)) == 4)
          and [c for c, _ in lines_of(client, recording.id)][:2] == ["me", "others"]
          and sorted(c for c, _ in lines_of(client, recording.id)[2:]) == ["me", "others"],
          str(lines_of(client, recording.id)))
    starts = [seg["start"] for seg in detail(recording)["segments"]]
    check("the lines of the two channels are on one clock",
          starts == sorted(starts) and starts[0] < 0.1 and 1.5 < starts[1] < 2.2, str(starts))
    recording.stop()
    row = wait(client, recording.id)
    check("stopping completes it", row["status"] == "completed" and row["model_id"] == "parakeet-tdt-0.6b-v3",
          str(row)[:300])
    check("with the lines of both",
          sorted(c for c, _ in lines_of(client, recording.id)) == ["me", "me", "others", "others"])
    mic_flac, system_flac = Path(row["audio_path"]).with_name("mic.flac"), Path(row["audio_path"]).with_name("system.flac")
    check("each channel is kept as FLAC, at its own rate, with every sample",
          sf.info(mic_flac).frames == recording.counts["mic"] and sf.info(mic_flac).samplerate == 48000
          and sf.info(system_flac).frames == recording.counts["system"]
          and sf.info(system_flac).samplerate == 44100,
          f"{sf.info(mic_flac)} {sf.info(system_flac)}")
    mix = sf.info(row["audio_path"])
    check("and one mix of both is what plays",
          mix.samplerate == 48000 and abs(mix.duration - recording.seconds) < 0.05
          and not list(recording.folder.glob("*.pcm")) and not list(recording.folder.glob("*.mix.pcm")),
          f"{mix.duration} {recording.seconds}")
    heard, rate = sf.read(row["audio_path"], dtype="float32")
    loud = lambda start, end: float(np.abs(heard[int(start * rate):int(end * rate)]).max())
    check("the mix has the microphone, the other side, and both together",
          0.15 < loud(0.0, 1.0) < 0.25 and 0.25 < loud(2.0, 3.0) < 0.35 and 0.8 < loud(4.0, 6.0) < 1.0,
          f"{loud(0.0, 1.0)} {loud(2.0, 3.0)} {loud(4.0, 6.0)}")

    print("meeting: exports name the speaker")
    txt = client.get(f"/api/transcripts/{recording.id}/export?format=txt").text.splitlines()
    check("text", txt[0] == "Me: line 2" and txt[1] == "Others: line 3", str(txt))
    srt = client.get(f"/api/transcripts/{recording.id}/export?format=srt").text
    check("subtitles", "\nMe: line 2\n" in srt and "\nOthers: line 3\n" in srt, srt[:200])
    vtt = client.get(f"/api/transcripts/{recording.id}/export?format=vtt").text
    check("WebVTT voice spans", "<v Me>line 2" in vtt and "<v Others>line 3" in vtt, vtt[:200])
    named = {"format": "vtt", "me": "Ich", "others": "Andere"}
    vtt = client.get(f"/api/transcripts/{recording.id}/export", params=named).text
    check("in the words of the interface language, if given", "<v Ich>" in vtt and "<v Andere>" in vtt, vtt)
    saved = client.post(f"/api/transcripts/{recording.id}/export", params={**named, "format": "txt"}).json()
    check("in the saved file as well", "Ich: " in Path(saved["path"]).read_text(encoding="utf-8"))
    md = client.get(f"/api/transcripts/{recording.id}/export?format=md").text
    check("Markdown", "**00:00** **Me:** line 2" in md and "**Others:** line 3" in md, md[:200])
    channels = [item["channel"] for item in json.loads(client.get(f"/api/transcripts/{recording.id}/export?format=json").text)["segments"]]
    check("JSON keeps the raw channel", channels[:2] == ["me", "others"], str(channels))

    print("meeting: improve accuracy reads each channel on its own")
    whisper.calls = 0
    response = client.post(f"/api/transcripts/{recording.id}/retranscribe")
    check("accepted", response.status_code == 202, response.text)
    row = wait(client, recording.id)
    got = lines_of(client, recording.id)
    check("Whisper ran once per channel", row["status"] == "completed" and whisper.calls == 2
          and row["model_id"] == "whisper-large-v3-turbo", f"{whisper.calls} {row['status']} {row.get('error')}")
    check("lines carry their speaker, merged by time",
          sorted(c for c, _ in got) == ["me"] * 3 + ["others"] * 3
          and [seg["start"] for seg in row["segments"]] == sorted(seg["start"] for seg in row["segments"]),
          str(got))

    print("meeting: record now, transcribe after")
    recording = Recording(live_text=False, channels=("mic", "system"))
    follow(client, recording)
    recording.moment(1.0, mic=0.2)
    recording.stop()
    client.post(f"/api/transcripts/{recording.id}/stop")
    row = wait(client, recording.id)
    check("Whisper takes both channels",
          row["status"] == "completed" and row["source"] == "both"
          and sorted(c for c, _ in lines_of(client, recording.id)) == ["me"] * 3 + ["others"] * 3,
          str(row)[:300])

    print("meeting: the backend restarts mid-recording")
    recording = Recording(channels=("mic", "system"))
    follow(client, recording)
    recording.moment(1.0, mic=0.2)
    recording.moment(1.0)
    recording.moment(1.0, system=0.3)
    recording.moment(1.0)
    wait_until(lambda: len(lines_of(client, recording.id)) == 2)
    live_service.shutdown()
    recording.moment(1.0, mic=0.4)       # recorded while the backend was away
    recording.moment(1.0)
    follow(client, recording)
    recording.moment(1.0, system=0.5)
    recording.moment(1.0)
    recording.stop()
    row = wait(client, recording.id)
    check("every sentence once, each on its own channel",
          row["status"] == "completed"
          and lines_of(client, recording.id)
          == [("me", "line 2"), ("others", "line 3"), ("me", "line 4"), ("others", "line 5")],
          str(lines_of(client, recording.id)))

    print("meeting: when the other side stays silent")
    recording = Recording(channels=("mic", "system"))
    follow(client, recording)
    recording.moment(1.0, mic=0.2)
    recording.moment(1.0)
    recording.stop()
    row = wait(client, recording.id)
    check("the microphone's lines are still labelled",
          row["status"] == "completed" and lines_of(client, recording.id) == [("me", "line 2")], str(row)[:200])
    check("and both files are kept", Path(row["audio_path"]).with_name("system.flac").is_file())

    print("meeting: not to be kept")
    config.save_settings({"preferences": {"keep_transcript_audio": False}})
    recording = Recording(channels=("mic", "system"))
    follow(client, recording)
    recording.moment(1.0, mic=0.2)
    recording.stop()
    row = wait(client, recording.id)
    check("every audio file goes",
          row["audio_path"] is None and not list(recording.folder.glob("*.flac")), str(row)[:200])
    config.save_settings({"preferences": {}})

    print("system audio alone")
    recording = Recording(channels=("system",))
    row = follow(client, recording).json()
    check("it is a system recording", row["source"] == "system", str(row))
    recording.add(1.0, 0.3, "system")
    recording.add(1.0, 0.0, "system")
    recording.stop()
    row = wait(client, recording.id)
    check("its lines need no speaker", row["status"] == "completed"
          and lines_of(client, recording.id) == [(None, "line 3")], str(lines_of(client, recording.id)))
    check("one FLAC, as for a note",
          Path(row["audio_path"]).name == "audio.flac" and sf.info(row["audio_path"]).samplerate == 44100
          and row["mic_path"] is None if "mic_path" in row else True)

    print("a recording that lists no audio")
    broken = Recording()
    meta = json.loads((broken.folder / "meta.json").read_text(encoding="utf-8"))
    meta["channels"] = {}
    (broken.folder / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
    response = follow(client, broken)
    check("is refused", response.status_code == 400, response.text)


def set_status(transcript_id: str, status: str) -> None:
    with session_scope() as session:
        session.get(Transcript, transcript_id).status = status


def test_handoffs(client, whisper, parakeet: FakeParakeet) -> None:
    print("hand-offs: the Editor, a voice sample, the text of a sample")
    whisper.lines, whisper.fail, whisper.installed = DEFAULT_LINES, None, True
    clip = _DATA_DIR / "twelve.mp3"
    subprocess.run([config.FFMPEG, "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=12", str(clip)],
                   check=True, capture_output=True)
    row = wait(client, upload(client, clip, "Interview.mp3").json()["id"])
    tid = row["id"]

    response = client.post(f"/api/transcripts/{tid}/to-asset")
    asset = response.json()
    check("the recording becomes a clip in the media bin",
          response.status_code == 201 and asset["kind"] == "clip" and asset["name"] == "Interview"
          and abs(asset["duration_seconds"] - 12) < 0.3, str(asset))
    check("it is a copy: the transcript keeps its own audio",
          Path(asset["path"]).is_file() and Path(asset["path"]) != Path(row["audio_path"])
          and Path(asset["path"]).parent == config.ASSETS_DIR and Path(row["audio_path"]).is_file(),
          f"{asset['path']} {row['audio_path']}")
    check("and the Editor lists it", any(a["id"] == asset["id"] for a in client.get("/api/edit/assets").json()))
    again = client.post(f"/api/transcripts/{tid}/to-asset").json()
    check("sending it again makes another file", again["path"] != asset["path"] and Path(again["path"]).is_file())
    check("an unknown transcript is a 404", client.post("/api/transcripts/nope/to-asset").status_code == 404)

    sample = lambda body, target=tid: client.post(f"/api/transcripts/{target}/voice-sample", json=body)
    response = sample({"channel": None, "start": 1.0, "end": 9.0})
    wav = sf.info(io.BytesIO(response.content)) if response.status_code == 200 else None
    check("a stretch of the audio comes back as a WAV, a little wider than asked",
          wav is not None and response.headers["content-type"] == "audio/wav"
          and wav.format == "WAV" and abs(wav.duration - 8.3) < 0.15, response.text[:200])
    for label, body in (("shorter than 5 s", {"start": 1.0, "end": 4.0}),
                        ("longer than 30 s", {"start": 0.0, "end": 31.0}),
                        ("backwards", {"start": 9.0, "end": 1.0})):
        response = sample({"channel": None, **body})
        check(f"a stretch {label} is refused", response.status_code == 400, response.text[:200])
    check("a channel that does not exist is refused", sample({"channel": "you", "start": 0, "end": 8}).status_code == 422)
    check("no scratch file is left", not list(config.TMP_DIR.glob("sample-*")))
    set_status(tid, "processing")
    check("while it is being worked on, both are refused (409)",
          client.post(f"/api/transcripts/{tid}/to-asset").status_code == 409
          and sample({"channel": None, "start": 1.0, "end": 9.0}).status_code == 409)
    set_status(tid, "completed")

    gone = wait(client, upload(client, clip, "Gone.mp3").json()["id"])
    Path(gone["audio_path"]).unlink()
    check("without its audio there is nothing to hand over",
          client.post(f"/api/transcripts/{gone['id']}/to-asset").status_code == 400
          and sample({"channel": None, "start": 1.0, "end": 9.0}, gone["id"]).status_code == 400)

    recording = Recording(channels=("mic", "system"))
    follow(client, recording, "Weekly call")
    recording.moment(3.0, mic=0.3)
    recording.moment(3.0, system=0.4)
    recording.stop()
    meeting = wait(client, recording.id)
    cut = lambda channel: sample({"channel": channel, "start": 0.0, "end": 5.5}, recording.id)
    mine, theirs = cut("me"), cut("others")
    check("a meeting is cut from the channel of that speaker",
          mine.status_code == 200 and theirs.status_code == 200
          and sf.info(io.BytesIO(mine.content)).samplerate == 48000
          and sf.info(io.BytesIO(theirs.content)).samplerate == 44100,
          f"{mine.status_code} {theirs.status_code} {meeting['status']}")
    first_seconds = lambda reply: float(np.abs(sf.read(io.BytesIO(reply.content), dtype="float32")[0][:48000 * 2 // 2]).max())
    check("so each has only their own sound",
          first_seconds(mine) > 0.25 and first_seconds(theirs) < 0.05,
          f"{first_seconds(mine)} {first_seconds(theirs)}")

    print("hand-offs: the text of a sample")
    before = len(client.get("/api/transcripts").json())
    start = lambda path: client.post("/api/transcripts/snippets", files={"file": (path.name, path.read_bytes())})
    response = start(clip)
    check("it is read in the background", response.status_code == 202 and response.json()["status"] in
          ("queued", "processing", "completed"), response.text)
    job = response.json()
    finished = lambda: client.get(f"/api/transcripts/snippets/{job['id']}").json()["status"] in ("completed", "failed")
    check("and finishes", wait_until(finished))
    job = client.get(f"/api/transcripts/snippets/{job['id']}").json()
    check("the text is all its lines, in one piece",
          job["status"] == "completed" and job["text"] == " ".join(item.text for item in DEFAULT_LINES)
          and job["language"] == "de", str(job))
    check("the upload is not kept", wait_until(lambda: not list(config.TMP_DIR.glob("snippet-*"))))
    check("and it is not a transcript", len(client.get("/api/transcripts").json()) == before)
    whisper.fail = "boom"
    job = start(clip).json()
    check("an engine failure is the answer of the job",
          wait_until(lambda: client.get(f"/api/transcripts/snippets/{job['id']}").json()["status"] == "failed")
          and "boom" in client.get(f"/api/transcripts/snippets/{job['id']}").json()["error"])
    whisper.fail = None
    long_clip = _DATA_DIR / "long.mp3"
    subprocess.run([config.FFMPEG, "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=130", str(long_clip)],
                   check=True, capture_output=True)
    response = start(long_clip)
    check("a whole recording is sent to Transcribe instead (400)",
          response.status_code == 400 and "minutes" in response.json()["detail"], response.text)
    junk = _DATA_DIR / "junk.mp3"
    junk.write_bytes(b"not audio")
    check("something unreadable is refused (400)", start(junk).status_code == 400)
    whisper.installed = False
    check("without the engine it is refused (409)", start(clip).status_code == 409)
    whisper.installed = True
    check("nothing is left in the scratch folder", not list(config.TMP_DIR.glob("snippet-*")))
    check("an unknown job is a 404", client.get("/api/transcripts/snippets/none").status_code == 404)


def dictate(client, recording: Recording):
    return client.post("/api/dictation/start", json={"recording_id": recording.id})


def finish_dictation(client, recording: Recording):
    return client.post("/api/dictation/finish", json={"recording_id": recording.id})


def set_preferences(client, **changes) -> None:
    current = client.get("/api/settings").json()["preferences"]
    response = client.put("/api/settings/preferences", json={**current, **changes})
    assert response.status_code == 200, response.text


def test_dictation(client, parakeet: FakeParakeet) -> None:
    print("dictation: hotkey text for other applications")
    rows = lambda: client.get("/api/transcripts").json()
    before = len(rows())

    note = Recording()  # an ordinary note is not a dictation
    check("a note can't be started as a dictation (400)", dictate(client, note).status_code == 400)
    check("a bad id is refused (422)",
          client.post("/api/dictation/start", json={"recording_id": "nope"}).status_code == 422)
    check("an unknown dictation can't be finished (400)",
          client.post("/api/dictation/finish", json={"recording_id": "e" * 32}).status_code == 400)

    recording = Recording(dictation=True)
    check("starting works", dictate(client, recording).status_code == 204)
    check("asking again changes nothing",
          dictate(client, recording).status_code == 204 and len(live_service._sessions) >= 1)
    recording.say(0.2)
    recording.add(0.8, 0.4)  # still speaking when the key is released
    recording.stop()
    started = time.monotonic()
    response = finish_dictation(client, recording)
    check("finish returns the whole text", response.status_code == 200
          and response.json() == {"text": "line 2 line 4", "complete": True}, response.text)
    check("without waiting for anything else", time.monotonic() - started < 5)
    check("nothing is kept: no transcript, no folder",
          len(rows()) == before + 0 and not recording.folder.exists() and recording.id not in live_service._sessions,
          str(rows())[:200])
    check("a second finish is refused", finish_dictation(client, recording).status_code == 400)

    print("dictation: cancelled")
    recording = Recording(dictation=True)
    dictate(client, recording)
    recording.say(0.2)
    wait_until(lambda: bool(live_service._sessions[recording.id].lines))
    recording.stop()
    response = client.post("/api/dictation/cancel", json={"recording_id": recording.id})
    check("cancel throws it all away", response.status_code == 204 and not recording.folder.exists()
          and recording.id not in live_service._sessions)

    print("dictation: silence")
    recording = Recording(dictation=True)
    dictate(client, recording)
    recording.add(1.0)
    recording.stop()
    check("only silence gives an empty text", finish_dictation(client, recording).json()["text"] == "")

    print("dictation: the engine breaks")
    hear = parakeet.recognize

    def broken(_samples):
        raise RuntimeError("boom")

    try:
        recording = Recording(dictation=True)
        dictate(client, recording)
        recording.say(0.2)
        wait_until(lambda: bool(live_service._sessions[recording.id].lines))
        parakeet.recognize = broken
        recording.add(1.0, 0.3)
        recording.stop()
        response = finish_dictation(client, recording)
        check("what was heard before is handed over, marked incomplete",
              response.json() == {"text": "line 2", "complete": False}, response.text)
        recording = Recording(dictation=True)
        dictate(client, recording)
        recording.add(1.0, 0.3)
        recording.stop()
        check("with nothing heard it is an error", finish_dictation(client, recording).status_code == 400)
    finally:
        parakeet.recognize = hear

    print("dictation: kept as a transcript")
    set_preferences(client, dictation_keep=True)
    try:
        recording = Recording(dictation=True)
        dictate(client, recording)
        recording.say(0.2)
        recording.say(0.3)
        recording.stop()
        check("the text comes back", finish_dictation(client, recording).json()["text"] == "line 2 line 3")
        row = wait(client, recording.id)
        check("and it is a completed transcript with its audio",
              row["status"] == "completed" and row["title"].startswith("Dictation ")
              and [s["text"] for s in row["segments"]] == ["line 2", "line 3"]
              and Path(row["audio_path"]).is_file(), str(row)[:300])
        leftover = Recording(dictation=True)
        live_service.adopt_recordings()
        check("a leftover dictation is adopted while keeping",
              client.get(f"/api/transcripts/{leftover.id}").status_code == 200)
    finally:
        set_preferences(client, dictation_keep=False)

    check("no finished recording or dictation stays in memory",
          wait_until(lambda: all(not s.done for s in list(live_service._sessions.values())), 5),
          str([s.id for s in live_service._sessions.values()]))

    print("dictation: a leftover from a lost backend")
    leftover = Recording(dictation=True)
    leftover.say(0.2)
    leftover.stop()
    live_service.adopt_recordings()
    check("is removed at start-up when nothing is kept", not leftover.folder.exists())

    print("dictation: the model stays loaded while it is on")
    set_preferences(client, dictation_enabled=False)
    parakeet.unload()
    saved = generation_service.IDLE_UNLOAD_SECONDS
    generation_service.IDLE_UNLOAD_SECONDS = 0.01
    try:
        parakeet.load()
        set_preferences(client, dictation_enabled=True)
        check("turning it on loads the model", wait_until(parakeet.is_loaded))
        time.sleep(0.05)
        generation_service._idle_check()
        check("idle unload leaves it", parakeet.is_loaded())
        unload_except("kokoro")
        check("so does making room on the GPU", parakeet.is_loaded())
        set_preferences(client, dictation_enabled=False)
        time.sleep(0.05)
        check("off again, it goes when idle", generation_service._idle_check() and not parakeet.is_loaded())
    finally:
        generation_service.IDLE_UNLOAD_SECONDS = saved
    bad = client.put("/api/settings/preferences", json={
        **client.get("/api/settings").json()["preferences"], "dictation_hotkey": "Ctrl+<script>"})
    check("a hotkey with odd characters is refused", bad.status_code == 422)


def test_live_memory(parakeet: FakeParakeet) -> None:
    print("live: when the model stays in memory")
    parakeet.load()
    check("making room on the GPU leaves it",
          "parakeet" not in unload_except("kokoro") and parakeet.is_loaded())

    saved = generation_service.IDLE_UNLOAD_SECONDS
    generation_service.IDLE_UNLOAD_SECONDS = 0.01
    try:
        with parakeet.holding():
            time.sleep(0.05)
            generation_service._idle_check()
            check("the idle unload leaves it during a recording", parakeet.is_loaded())
            unload_all()
            check("so does unloading everything", parakeet.is_loaded())
        time.sleep(0.05)
        check("once idle it goes", generation_service._idle_check() and not parakeet.is_loaded())
    finally:
        generation_service.IDLE_UNLOAD_SECONDS = saved


def main() -> int:
    whisper, speech = FakeWhisper(), FakeSpeech()
    parakeet = FakeParakeet()
    live_service.SileroStream = FakeVad
    saved = dict(_REGISTRY)
    _REGISTRY.update({"whisper": whisper, "kokoro": speech, "parakeet": parakeet})
    try:
        with TestClient(create_app()) as client:
            clip = make_media(_DATA_DIR / "call.mp3")
            test_engine(client, whisper, clip)
            transcript_id = test_transcribe(client, whisper, clip)
            test_export(client, transcript_id)
            test_search_and_edit(client, transcript_id)
            test_retranscribe(client, whisper, transcript_id)
            test_queue_and_cancel(client, whisper, clip)
            test_media(client, whisper, clip)
            test_decoding()
            test_stale()
            test_segmenter()
            test_live(client, parakeet)
            test_live_memory(parakeet)
            test_meeting(client, whisper, parakeet)
            test_handoffs(client, whisper, parakeet)
            test_dictation(client, parakeet)
    finally:
        _REGISTRY.clear()
        _REGISTRY.update(saved)
    print(f"{PASSED} passed, {FAILED} failed  (data dir: {_DATA_DIR})")
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
