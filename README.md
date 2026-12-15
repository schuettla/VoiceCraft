# VoiceCraft

**Your audio studio, on your own computer.**

Clone a voice, turn a script into speech, make music and sound effects from a
few words, and mix it all on a multitrack timeline. Going the other way, it
turns recordings, calls and your own dictation into text. VoiceCraft is free,
open source, and runs on your machine: your voice samples, scripts, recordings
and audio are not sent to a cloud.

**[Download the latest version](https://github.com/schuettla/VoiceCraft/releases/latest)**
for Windows, Linux and Apple Silicon Macs.

![VoiceCraft: a podcast script on the left, the generated takes on the right](public/screenshots/generate.png)

## Why VoiceCraft

- **Private by design.** Speech, music and effects are generated locally, and
  speech is transcribed locally. The network is used for the setup download, the
  models you choose to download and an update check that you can turn off.
- **No meter running.** No VoiceCraft account, subscription or per-character
  credits. Redo a line as often as you like.
- **One app from idea to finished file.** Voices, music, sound effects,
  transcription, a library and an editor, without moving files between tools.
- **No manual setup.** No Python to install, no terminal, no admin rights. The
  app sets up its own private runtime.
- **Works with the hardware you have.** Speech runs without a graphics card
  (more slowly); NVIDIA and Apple Silicon GPUs are used when present.
- **Your originals are safe.** Every edit and export writes a new file.
- **Clear licences.** Each model's licence is shown before you download it.

## Give your script a voice

Clone a voice from a short reference clip with **Qwen3-TTS** or **KittenTTS 2**,
or pick one of the preset voices (115 in KittenTTS 2, 28 in Kokoro). Test a
voice before you write the whole script, then queue as many takes as you need.

![Profiles: preset voices and a cloned voice, each with a Test voice button](public/screenshots/profiles.png)

## Make the music and the sound effects too

| ![Music mode: describe a style and set the length](public/screenshots/generate-music.png) | ![Sound FX mode: describe a sound and choose the number of takes](public/screenshots/generate-soundfx.png) |
|---|---|
| **Music** from a style description, instrumental or with lyrics | **Sound effects and ambiences** of up to 30 s, with 1–4 takes |

With Stable Audio 3 you can also start from an existing clip: make a variation,
extend it, or replace one part and keep the rest. Music and sound effects are
not supported on macOS yet, and some models need an NVIDIA GPU
([details](#music-and-sound-effects)).

## Finish it on a real timeline

Trim, split, fade and crossfade. Duck the music under the voice. Add effects per
clip, per track or on the master, remove silence, check the loudness and export
to a LUFS target as **WAV, MP3, OGG or FLAC**.

![Editor: media bin, voice and music tracks, and the clip inspector](public/screenshots/editor.png)

## Turn speech into text

The **Transcribe** page records and transcribes on this computer:

- **Microphone**: dictate notes and scripts, with the text appearing as you speak.
- **Computer audio**: a call, a video or a stream that your computer is playing.
- **Both**: meetings and interviews, with your side labelled **Me** and the
  computer's side **Others**.
- **A file**: any audio or video file, or a clip you already made in VoiceCraft.
- **A hotkey in any other application**: hold it, speak, let go, and the text is
  typed where your cursor is. See [Dictate into other applications](#dictate-into-other-applications).

Correct lines in place, search, play from any line, then copy the text or export
it as TXT, Markdown, SRT, VTT or JSON. Send it on as a script to Generate, send
the audio to the Editor, or cut 5–30 s of one speaker into a new voice profile.
Details are under [Transcribe](#transcribe).

## Find everything again

Every generation and export lands in one library. Search scripts, prompts and
lyrics, filter and group, mark favourites and export in bulk.

![Library: voice, music and sound effect clips grouped by date](public/screenshots/library.png)

## Make it yours

Ten colour schemes (six dark, four light, including high contrast) and an
interface in English, German, Spanish, French and Italian.

| ![Settings: language choice and the ten colour schemes](public/screenshots/settings.png) | ![The editor in the Paper Light scheme with a German interface](public/screenshots/editor-german-light.png) |
|---|---|
| Choose a language and a colour scheme | The editor in Paper Light, in German |

## Download

[![Latest release](https://img.shields.io/github/v/release/schuettla/VoiceCraft?label=latest%20release)](https://github.com/schuettla/VoiceCraft/releases/latest)

**[Download the latest version](https://github.com/schuettla/VoiceCraft/releases/latest)**
(always the newest release; pick the file for your system under **Assets**).

| System | Download | Notes |
|---|---|---|
| **Windows 10/11 (64-bit)** | `VoiceCraft_<version>_x64-setup.exe` | Installer. |
| | `VoiceCraft_v<version>_x64-portable.exe` | Single file, no install. Just run it. |
| **macOS (Apple Silicon)** | `VoiceCraft_<version>_aarch64.dmg` | Intel Macs are not supported. |
| **Linux (x86_64)** | `VoiceCraft_<version>_amd64.AppImage` | |

Not sure which one? Windows: the `setup.exe`. Mac: the `.dmg`. Linux: the
`.AppImage`. Ignore the `.app.tar.gz` file; it is only an internal build artifact.

**Staying up to date.** VoiceCraft checks GitHub for a newer release when it
starts (at most once a day) and shows a notice with a **Download** button. It
never downloads or installs anything by itself. You can turn the check off or run
it by hand under **Settings → Updates**. To update, download the newest file from
the link above and install it over the old one; your voices, library and models
are kept.

## Install and run

The apps are unsigned, so your OS warns once on first launch:

- **Windows**: SmartScreen shows a warning. Click **More info → Run anyway**.
- **Linux (AppImage)**: `chmod +x VoiceCraft_*.AppImage`, then run it. On
  Ubuntu 22.04+ you may need `sudo apt install libfuse2` first.
- **macOS**: open the `.dmg` and drag VoiceCraft into Applications. The app isn't
  notarized, so Gatekeeper blocks the first launch. On macOS 15+, right-click →
  Open no longer works. Go to **System Settings → Privacy & Security → "Open
  Anyway"** instead, or run `xattr -cr /Applications/VoiceCraft.app` in Terminal.

You don't need to install Python, open a terminal or have admin rights. On first
launch the app shows a setup screen that:

1. detects your GPU (CUDA on NVIDIA, Metal on Apple Silicon, CPU otherwise),
2. downloads a **private Python 3.12** and ffmpeg if they aren't already
   present (nothing is installed system-wide),
3. creates a runtime environment in the app's data folder,
4. installs PyTorch (the right build for your GPU) and the speech engines
   (Qwen3-TTS, KittenTTS, Kokoro), streaming progress into the window,
5. downloads the Kokoro voice model,
6. starts the backend and opens the studio.

Re-run setup any time from **Engine setup** in the sidebar (or **Settings →
Re-run setup**), for example after changing your GPU. If a new version of the
app needs a newer runtime, the setup screen offers to rebuild it. Your voices,
library and downloaded models are not touched.

Music, sound-effect and transcription engines are not part of first-run setup.
You install each one from the **Models** page when you want it (see "Music and
sound effects" and "Transcribe" below).

## Making an episode

1. **Profiles**: create a voice.
   - **Qwen3-TTS**: upload a 10–30 s reference clip. Add the clip's transcript
     too; the clone is noticeably closer with it.
   - **KittenTTS 2**: either clone (a 5–30 s clip plus its transcript, which is
     required) or pick one of its 115 preset voices.
   - **Kokoro**: pick a preset voice. Kokoro can't clone, but it is fast on a CPU.

   Creating a cloned profile runs the clip through the model once and stores the
   resulting voice print, so every later generation reuses it. **Test voice**
   speaks a line so you can judge the result before writing a script.
2. **Generate**: pick the voice, paste the script and choose the output format.
   The **Model** list shows the models of that voice's engine and what each one
   still needs, if anything. For KittenTTS 2 you can also choose a **Stable** or
   **Expressive** style, set a seed, and use tags such as `[joyful]`,
   `<laugh>` or `(((word)))` for emphasis. Jobs queue and run one at a time;
   their status survives a restart.
3. **Library**: every generation and export in one place:
   - tabs for Voice, Music, Sound FX and Exports;
   - search across scripts, prompts and lyrics;
   - filters by status, voice and favourites;
   - grouping by date, type, voice, engine, length or format, and several sort
     orders;
   - select several items to export, favourite or delete them together;
   - **Show details** shows the settings a clip was made with;
   - **Use voice & script** sends a speech clip back to Generate, and **Edit
     clip…** starts a new music or sound-effect clip from an existing one.

   Exports are new files; the original is never touched.
4. **Editor**: a multitrack timeline.
   - **Media bin**: voice, music and sound-effect clips, filterable by type, next
     to imported audio and intro/outro slots.
   - **Editing**: drag clips onto tracks, trim, split with the razor tool, fade,
     crossfade and snap. Ripple-delete or gap a range, add markers, undo and redo.
   - **Tracks**: mute and solo, and duck one track under another (a music bed
     under a voice).
   - **Effects** per clip, track and master: EQ, compression, limiting, gate,
     noise and hum removal, de-click, reverb, echo, pitch, tempo and more. Freeze
     a clip's effects into a new asset when you like the result.
   - **Silence removal** and a **loudness report**, then export with loudness
     normalisation to a LUFS target.
5. The finished file lands in the app data folder's `edits/` directory.

Every edit writes a new file; sources are never overwritten.

## Music and sound effects

The **Generate** page switches between **Voice**, **Music** and **Sound FX**.
Each mode has a **Model** list at the top. It shows every model of that kind,
ready ones first, with what the others still need: the engine installed, the
model downloaded, or a GPU this machine doesn't have. When a model isn't ready
yet, the page shows a card that says what is missing and links to the Models
page.

- **Music**: a style description (genre, instruments, mood, tempo), either
  instrumental or with lyrics, a length, and an optional seed, step count and
  guidance.
- **Sound FX**: a description, a length of up to 30 s, and 1–4 takes (variations
  made one after another).
- **Start from a clip**: the wand button on a finished music or sound-effect clip
  (or **Edit clip…** in the Library) starts a new one from it:
  - **Variation**: a new take that stays close to the clip, with a slider for how
    much may change.
  - **Extend**: keeps the clip and continues it.
  - **Replace a part**: regenerates the section you mark and keeps the rest.

  Stable Audio 3 is the engine that can do this.
- Default lengths, takes and vocals are set in **Settings**.

| Engine | Makes | Hardware |
|---|---|---|
| **ACE-Step 1.5** | music, instrumental or with lyrics | NVIDIA GPU with about 6 GB of VRAM or more. On cards under 8 GB, or older than the RTX 30 series, clips are limited to 30 s. |
| **MOSS-SoundEffect v2** | sound effects and ambiences | NVIDIA GPU. On small cards it runs with offloading and takes minutes per clip. |
| **Stable Audio 3 Small** | music (up to 2 min) and sound effects, instrumental only | Runs on a CPU or a small GPU, so a PC without NVIDIA gets this one. |
| **Stable Audio 3 Medium** | music (up to 6 min 20 s), instrumental only | NVIDIA RTX 30 series or newer. |

Music and sound effects are not supported on macOS yet.

To start, open **Models → Music generation** (or **Sound effects**), click
**Install engine**, then **Download** a model. Installing adds the engine's
Python packages to the app's runtime and restarts the backend. Stable Audio 3 is
one package for both lists, so installing or removing it applies to both.
Removing a model also removes the files the app prepared for it.

**Gated models (Stable Audio 3).** Hugging Face only serves these to an account
that has accepted the model's terms. To set this up once:
1. Sign in at huggingface.co, open each model's page and accept its terms.
2. Create a **read** token at huggingface.co/settings/tokens.
3. Paste it under **Models → Hugging Face access** (or on the install card in
   Generate).

VoiceCraft uses the token only for those downloads, keeps it in its own data
folder (`secrets/hf_token`) and never shows it again. If you haven't pasted one,
a token from your own Hugging Face login (`HF_TOKEN`, `huggingface-cli login`) is
used. The download also fetches the model's text encoder (a second repository,
about 1.2 GB), which may have its own terms. If Hugging Face refuses it, the
message names the repository.

The app data folder is `%LOCALAPPDATA%\VoiceCraft` on Windows,
`~/Library/Application Support/VoiceCraft` on macOS, and
`~/.local/share/VoiceCraft` (or `$XDG_DATA_HOME`) on Linux.

## Transcribe

The **Transcribe** page turns speech into text, next to Generate and Profiles.
Everything runs locally: audio is captured by the desktop app, written to disk
and read by the backend, and nothing is uploaded.

To start, open **Models → Transcription**, click **Install engine**, then
**Download** the models you want. Whisper handles files and "Improve accuracy";
Parakeet shows live text while you record and powers hotkey dictation. You can
record without Parakeet and have Whisper transcribe afterwards.

| Source | Use it for | Text appears |
|---|---|---|
| **Microphone** | dictating notes and scripts | live |
| **Computer audio** | calls, videos and streams playing on this computer | live |
| **Both** | meetings and interviews, labelled **Me** and **Others** | live |
| **A file** (audio or video) or an existing clip | recordings you already have | with a progress bar |
| **Hotkey** | writing into Word, a browser, a chat, an editor | typed at your cursor when you let go |

**Recording.** Choose **Record…**, pick the source and a device, and check the
level meter before you start. A red indicator with the elapsed time stays in the
status bar on every page. You can pause, resume and stop; finished sentences
appear as fixed lines, and the sentence being spoken appears greyed and may still
change. One recording runs at a time. Closing the app asks first, and a recording
that was cut off (a crash, say) can be recovered on the next start. Speech is cut
into sentences by a voice-activity detector, so silence and music alone give "no
speech found".

**Meetings.** *Both* records your microphone and the computer's audio as two
channels, which is how it labels lines **Me** and **Others** without needing to
tell voices apart. It does not separate several people within one channel. Wear
headphones, or the microphone also picks up the other side from your speakers
and lines show up twice. Recording other people may require their consent, and
computer audio includes everything the output device plays, notifications
included.

**After a recording or file.**

- Click a line to play from there; the text follows along.
- Edit any line in place, rename the transcript, find and replace.
- **Improve accuracy** runs Whisper over the saved audio (once per channel for a
  meeting). The old lines stay until the new ones are complete, and it warns first
  if you have edited lines, because the new run replaces them.
- **Copy** as plain text or with timestamps, or **Export** as TXT, Markdown, SRT,
  VTT or JSON. Speaker labels are named in the export.
- **Send to** another page: the text as a **script in Generate**, the audio to the
  **Editor's media bin**, or **Pick lines…** to choose lines and then **Use as
  script** or **Make a voice**. A voice needs 5–30 s of one speaker; the Profiles
  form opens with the sample and its transcript already filled in, and creating
  the profile is your step.
- The **Library** and the **Editor's media bin** have a **Transcribe** action for
  any clip, and Profiles has **Fill in from the sample** to write a cloning
  sample's transcript for you (KittenTTS 2 needs one).
- Transcribed audio is kept by default, so playback and "Transcribe again" keep
  working. A setting discards it after transcription.
- Deleting a transcript removes its text and its audio, after a confirmation.

**Languages.** Parakeet covers 25 European languages and picks the language
itself; for any other, turn live text off and let Whisper transcribe after you
stop. Whisper knows about 99 languages. The interface language is separate.

**Hardware.** Parakeet runs on the CPU (about 1 GB of memory while a recording
runs), so it takes no VRAM and does not wait behind a speech or music job. Whisper
uses an NVIDIA GPU when there is one (about 1.2 GB of VRAM) and a CPU otherwise,
which is many times slower; it runs through the same one-job-at-a-time queue as
generation, so a long file holds the queue. On macOS Whisper runs on the CPU.

**Platforms.** Recording and dictation are built for Windows, macOS and Linux, but
Windows is the one they were tested on. The macOS and Linux versions compile but
have not been run on those systems yet, so treat them as untested.

- macOS asks for microphone permission, computer audio needs macOS 14.6 or newer,
  and dictation into other applications needs Accessibility permission.
- On Linux, computer audio comes through PulseAudio or PipeWire. Dictation works
  under X11; Wayland doesn't let programs grab keys or type into others, so it is
  not available there.
- On Windows, if the microphone level stays at zero, check that "Let desktop apps
  access your microphone" is on in the privacy settings.

### Dictate into other applications

Dictation is **off until you turn it on** under **Settings → Dictation**, because
it adds a global hotkey and a tray icon, and keeps the Parakeet model (about 1 GB)
in memory. It needs the transcription engine and Parakeet from the Models page.

1. Enable it and confirm the hotkey (default `Ctrl+Shift+Space`; modifier keys
   plus one other key, and avoid `Ctrl+Alt`, which is AltGr on many keyboards).
2. In any application, put the cursor where the text should go.
3. Hold the hotkey and speak. A small indicator with a level meter floats on
   screen and never takes the keyboard focus.
4. Let go. The indicator shows "Transcribing…", then the text is typed at your
   cursor.

- **Hold or press twice.** *Hold to talk* is the default (stops after 2 minutes).
  *Press to start, press to stop* suits longer dictation, up to 10 minutes, and
  `Esc` cancels it. While holding there is no cancel, since `Esc` with `Ctrl+Shift`
  held would open the Task Manager.
- **Type or paste.** Typing leaves your clipboard alone. Some apps autocorrect or
  auto-complete typed text, and there pasting is better; the clipboard text is put
  back afterwards, but an image or files on it are lost. Very long text can take a
  few seconds to show in the target application when typed.
- **Enter is never pressed.** Line breaks become spaces, so nothing is sent in a
  chat or run in a terminal.
- **If you switched windows** while it was transcribing, or the target runs as
  administrator, nothing is typed: the text goes to the clipboard and the
  indicator says so. **Copy last dictation** in the tray menu recovers text that
  ended up nowhere; it is held in memory only.
- **Nothing is kept:** the audio is deleted after typing and the text is not
  saved, unless you turn on **Keep dictations in Transcribe**.
- **VoiceCraft has to be running.** While dictation is on, closing the window
  leaves the app in the tray (Open, Pause dictation, Copy last dictation, Quit).
  **Start when I log in** is a separate setting, off by default, and starts the
  app in the tray without a window. A second launch opens the running app instead
  of starting another.

On Windows it has been tried against a Tk text box, a native Win32 text box and
a browser-engine text area. It has not yet been tried in Word, VS Code or a
terminal, so if one of those mishandles typed text, try paste mode.

## Models

The **Models** page is where weights are downloaded, removed and chosen:

| Model | Use | Size | License |
|---|---|---|---|
| Qwen3-TTS 0.6B (Base) | speech, cloning; the default, fits a 6 GB card | ~2.2 GB | Apache 2.0 |
| Qwen3-TTS 1.7B (Base) | speech, cloning; wants 8 GB of VRAM | ~5.4 GB | Apache 2.0 |
| Kokoro 82M | speech, 28 preset voices, runs on CPU | ~0.4 GB | Apache 2.0 |
| KittenTTS 2 | speech, cloning and 115 preset voices; GPU strongly advised | ~1.1 GB + a ~1 GB vocoder file | Stellon Labs Community License |
| KittenTTS 2 (small) | the same, smaller weights | ~0.6 GB + the vocoder file | Stellon Labs Community License |
| ACE-Step 1.5 (turbo) | music, the default | ~10.8 GB | MIT |
| ACE-Step 1.5 (quality) | music, slower, aimed at quality | ~5.1 GB, plus ~1.5 GB it shares with turbo | MIT |
| ACE-Step 1.5 (base) | music, the untuned foundation model, 50 steps | ~5.1 GB, plus ~1.5 GB it shares with turbo | MIT |
| ACE-Step 1.5 XL (turbo) | music, larger model | ~21.4 GB | MIT |
| ACE-Step 1.5 XL (quality) | music, larger model, quality fine-tune | ~21.4 GB | MIT |
| ACE-Step 1.5 XL (base) | music, larger untuned foundation model | ~21.4 GB | MIT |
| MOSS-SoundEffect v2 | sound effects and ambiences, up to 30 s | ~12.1 GB | Apache 2.0 |
| Stable Audio 3 Small (music) | lite music, CPU or small GPU, up to 2 min, instrumental, gated | ~2.3 GB + ~1.2 GB text encoder | Stability AI Community License |
| Stable Audio 3 Medium (music) | larger music model, up to 6 min 20 s, instrumental, gated; RTX 30 series or newer | ~8 GB + ~1.2 GB text encoder | Stability AI Community License |
| Stable Audio 3 Small (sound effects) | lite sound effects, CPU or small GPU, gated | ~2.3 GB + ~1.2 GB text encoder | Stability AI Community License |
| Whisper large-v3-turbo | transcription of files and "Improve accuracy", about 99 languages; NVIDIA GPU or CPU | ~1.6 GB | MIT |
| Parakeet TDT 0.6B v3 (int8) | live text and hotkey dictation, 25 European languages; CPU | ~0.7 GB | CC BY 4.0 |

Sizes are approximate; the Models page shows the real figure once a model is on
disk. A model that needs a newer GPU than yours is still listed, with the
reason, but can't be downloaded or chosen.

**Which model is used.** **Use this model** on the Models page sets each
engine's active model, and the Generate page starts from it. Picking another
model in Generate's **Model** list uses that one for the job, which then becomes
the active one. The choice is stored in `settings.json` in the app data folder.
`VOICECRAFT_QWEN_MODEL` / `VOICECRAFT_KOKORO_MODEL` override it if set.

**Where weights live.** Weights are kept in the **Hugging Face hub cache**, not
the app data folder, so they are shared with every other Hugging Face tool on
the machine. **Change** points the app at a different cache (useful when `C:` is
full) and copies nothing: models already in the new folder show up immediately,
and models left in the old one show as not downloaded. **Reset** goes back to
the Hugging Face default (`~/.cache/huggingface/hub`, or whatever `HF_HOME` /
`HF_HUB_CACHE` say).

### Licences

VoiceCraft ships no model weights. Each model is downloaded from its authors'
repository, and its licence is between you and them. The Models page shows every
entry's licence tier and links to its terms, and **Settings → About** lists the
credits. Some licences restrict commercial use of what you make, so read them
before using output in monetised work.

**KittenTTS 2: Powered by KittenML.** Its weights are under the
[Stellon Labs Community License](https://huggingface.co/KittenML/kitten-tts-2/blob/main/LICENSE.md):
free for personal use, with commercial use subject to the licence's terms
(including a revenue limit).

**Parakeet TDT 0.6B v3** is by NVIDIA, released under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), which requires
credit. The ONNX conversion VoiceCraft downloads is by istupakov. Whisper
large-v3-turbo (MIT) is downloaded from its `faster-whisper` conversion.

**Stable Audio 3: Powered by Stability AI.** Its weights are under the
[Stability AI Community License](https://stability.ai/license): free for personal
use and for organisations below $1M annual revenue; larger ones need a licence
from Stability. The `stable-audio-3` code the app installs is MIT.

## Settings

The **Settings** page has:
- **Hardware**: the GPU and precision the engines use, VRAM in use and a **Free
  VRAM** button.
- **Defaults**: for new profiles and exports.
- **Music, sound effects and voices**: default music length and vocals, sound
  effect length and takes, the KittenTTS 2 style, and how long models stay
  loaded when the app is idle (0 keeps them loaded).
- **Storage**: the ffmpeg binaries in use, and the data folder broken down by
  kind with **Reclaim space**, which deletes scratch files and orphans, never
  anything the app still lists.
- **Transcription**: whether a transcript keeps its audio after transcription
  (on by default).
- **Dictation**: the hotkey that types into other applications, off until you
  enable it, with its mode, how the text gets in, keeping dictations, and
  starting when you log in (see [Dictate into other
  applications](#dictate-into-other-applications)).
- **Updates**: the version you run, a **Check now** button, and a switch for the
  check at startup.
- **About**: credits for the model authors, with links to their licences.

The backend listens on **127.0.0.1:17610**. `VOICECRAFT_PORT` overrides it
(change `app/src/lib/api.ts`, `src-tauri/src/backend.rs` and the CSP in
`tauri.conf.json` to match).

## Requirements

- Windows 10 1803+ or Windows 11; a modern x86_64 Linux desktop (AppImage); or
  macOS 11+ on Apple Silicon (Intel Macs are not supported).
- **GPU**:
  - **Speech**: an NVIDIA GPU is optional. CPU works but is slow, and the app
    says so. Apple Silicon gets Metal (MPS) acceleration automatically.
  - **Music and sound effects**: ACE-Step and MOSS need an NVIDIA GPU.
    Stable Audio 3 Small runs without one.
  - **Transcription**: no GPU needed. Parakeet (live text, dictation) runs on the
    CPU; Whisper uses an NVIDIA GPU when present and is much slower without one.
  - **Recording**: a microphone for Microphone and Both. Computer audio needs
    only a sound output. Files need neither.
- **Disk**: the shared runtime takes a few GB. Each model adds its own download,
  from ~0.4 GB for Kokoro up to ~21 GB for ACE-Step XL. A recording takes about
  350 MB per hour per channel while it is being made.
- Nothing else: the app installs Python and ffmpeg itself.

## Developing

You need Python 3.12, Node 20+, Rust (stable), the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS
(Windows: MSVC build tools + WebView2; Linux: `libwebkit2gtk-4.1-dev`,
`libappindicator3-dev`, `librsvg2-dev`, `patchelf`; macOS: Xcode command line
tools), and `ffmpeg` / `ffprobe` on `PATH` to run the backend directly.

```
app/         React + TypeScript + Tailwind (Vite): Profiles, Generate, Transcribe, Library, Editor, Models, Settings
src-tauri/   Tauri (Rust) desktop shell: launches the backend as a child process, captures audio, hotkey dictation
backend/     FastAPI + SQLite + ffmpeg  (see backend/README.md)
website/     Public landing page: static HTML, CSS and JavaScript, no build step
```

```powershell
# 1. backend deps (see backend/README.md for the platform-specific torch command first)
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r backend\requirements.txt

# 2. frontend + Tauri CLI
npm install
npm --prefix app install

# 3. run the whole app (Tauri starts the backend itself)
npm run dev
```

macOS / Linux equivalents for step 1:

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
```

Backend or frontend alone:

```powershell
npm run backend:dev    # http://127.0.0.1:17610/docs
npm run app:dev        # http://localhost:5173
npm run backend:test   # ffmpeg-backed smoke test, no models needed
```

The other backend test suites run the same way and need no models or GPU:
`python backend/tests/test_<name>.py` (`plumbing`, `audio`, `sa3`, `kitten`,
`timeline`, `transcribe`).

`npm run dev` starts the Python backend with `.venv\Scripts\python.exe`
(`.venv/bin/python` on macOS/Linux), or `python` if there is no venv. To attach
your own backend instead:

```powershell
$env:VOICECRAFT_BACKEND_CMD = "none"   # Tauri won't spawn one
```

(`export VOICECRAFT_BACKEND_CMD=none` on macOS/Linux.)

## License

VoiceCraft is MIT-licensed (see [LICENSE](LICENSE)). Model weights are not part
of the project and keep their own licences (see [Licences](#licences)).
