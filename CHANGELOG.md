# Changelog

Release notes for every VoiceCraft release, newest first. A release is a `vX.Y.Z`
tag that matches the version in `src-tauri/tauri.conf.json`.

## 0.1.1 - 2026-12-15

### Added
- **Transcribe page.** Record and transcribe on this computer, with nothing
  uploaded. Sources: microphone, computer audio, both at once (lines labelled
  **Me** and **Others**), or an audio or video file.
- **Live text while recording** with Parakeet (25 European languages, runs on the
  CPU). Whisper transcribes files and powers **Improve accuracy**, which re-runs
  the saved audio.
- **Hotkey dictation** into other applications: text is typed at your cursor when
  you let go of the key. Dictation on Linux works under X11 only.
- Transcript tools: edit lines in place, find and replace, copy as plain text or
  with timestamps, and export as TXT, Markdown, SRT, VTT or JSON.
- Send transcripts on: as a script in Generate, as audio into the Editor's media
  bin, or as a voice sample for Profiles. The Library and media bin get a
  **Transcribe** action, and Profiles gets **Fill in from the sample**.
- A recording indicator in the status bar on every page, with recovery of a
  recording that was cut off by a crash.
- Interface languages: English, German, Spanish, French and Italian, chosen per
  device in Settings.
- Ten colour schemes, including Paper Light.
- Speech enhancement rework.

### Changed
- Visual overhaul and layout adaptation across the app.
- macOS builds now ship microphone permission and entitlement files.

### Known limitations
- Recording and dictation were tested on Windows only. The macOS and Linux builds
  compile but have not been run on those systems.

## 0.1.0 - 2026-11-10

First release, summarised from the commit history.

- Text-to-speech with voice profiles and cloning (Qwen3-TTS, KittenTTS 2).
- Music and sound-effect generation.
- A library and an editor for the generated audio.
- Audio enhancement and MP3 export settings.
- Dependency-free first-run setup on Windows, macOS and Linux.
- In-app update notification.
