//! Microphone and system-audio capture for the Transcribe section
//! (plans/transcribe.md §4.1).
//!
//! The shell records; the Python backend reads the growing files. There is no
//! network code here, and the audio survives a backend restart or crash.
//!
//! - `<data>/recordings/<id>/mic.pcm`, `system.pcm`: mono 16-bit little-endian,
//!   at each device's rate. A note holds one of them, a meeting both.
//! - `<data>/recordings/<id>/meta.json`: rates, state, byte counts once stopped
//!
//! One thread per session owns the streams (streams are not `Send` everywhere)
//! and writes the files, so the audio callbacks only convert and hand over.
//! The same session without files is the level meter shown before recording.
//!
//! **Several channels share one timeline.** Windows loopback delivers nothing
//! while nothing plays, so each packet is placed by its capture time (one clock
//! for every stream, `clock_ns`) and the gap before it is filled with silence.
//! Both files then start together and last as long as the recording, which is
//! what lets the backend merge their lines by time.
//!
//! What the systems do differently is in `mod device`, `clock_ns` and
//! `free_bytes`; everything else is the same on all three.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::setup;

const LEVEL_EVERY: Duration = Duration::from_millis(100);
const DISK_CHECK_EVERY: Duration = Duration::from_secs(5);
/// Recording one hour of one channel takes about 350 MB.
const MIN_FREE_TO_START: u64 = 500 * 1024 * 1024;
const MIN_FREE_TO_GO_ON: u64 = 100 * 1024 * 1024;
/// A hole in the timestamps below this is jitter, not lost or silent audio.
const GAP_FLOOR_MS: i64 = 50;

/// Which side of the conversation a stream hears.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Chan {
    /// A microphone: what you say.
    Mic,
    /// An output device, recorded as loopback: what the computer plays.
    System,
}

impl Chan {
    fn file(self) -> &'static str {
        match self {
            Chan::Mic => "mic.pcm",
            Chan::System => "system.pcm",
        }
    }

    fn key(self) -> &'static str {
        match self {
            Chan::Mic => "mic",
            Chan::System => "system",
        }
    }

    /// The code of the notice when this channel is lost but another carries on.
    fn lost(self) -> &'static str {
        match self {
            Chan::Mic => "mic_lost",
            Chan::System => "system_lost",
        }
    }
}

/// What a session records, as the UI names it.
fn source_name(wants: &[Want]) -> &'static str {
    match (
        wants.iter().any(|w| w.chan == Chan::Mic),
        wants.iter().any(|w| w.chan == Chan::System),
    ) {
        (true, true) => "both",
        (false, true) => "system",
        _ => "mic",
    }
}

/// One stream to open: `device` None means the default, followed when it changes.
#[derive(Clone, Debug)]
struct Want {
    chan: Chan,
    device: Option<String>,
}

fn wants(source: &str, mic: Option<String>, system: Option<String>) -> Result<Vec<Want>, String> {
    let mic = Want { chan: Chan::Mic, device: mic };
    let system = Want { chan: Chan::System, device: system };
    match source {
        "mic" => Ok(vec![mic]),
        "system" => Ok(vec![system]),
        "both" => Ok(vec![mic, system]),
        other => Err(format!("capture_failed: unknown source {other}")),
    }
}

/// A recording device, as the picker lists it.
#[derive(Clone, Serialize)]
pub struct AudioSource {
    pub id: String,
    pub name: String,
    pub default: bool,
}

#[derive(Serialize)]
pub struct AudioSources {
    /// Microphones.
    pub inputs: Vec<AudioSource>,
    /// Output devices, whose sound can be recorded as loopback.
    pub outputs: Vec<AudioSource>,
    /// Why computer audio can't be recorded, or not from every output: a code
    /// the UI translates.
    pub system_note: Option<&'static str>,
    /// Free space where recordings go, if it can be told.
    pub free_bytes: Option<u64>,
}

/// What the UI shows about a running session. `id` is null for the level meter.
#[derive(Clone, Serialize)]
pub struct CaptureStatus {
    pub id: Option<String>,
    /// `mic`, `system` or `both`.
    pub source: String,
    pub paused: bool,
    /// Length of the audio recorded, pauses excluded.
    pub seconds: f64,
    /// Peak since the last report, 0..1, of the loudest channel.
    pub level: f32,
    pub mic_level: f32,
    pub system_level: f32,
    pub device: String,
    pub live_text: bool,
}

/// Why a session ended on its own. The UI translates the code.
#[derive(Clone, Serialize)]
struct CaptureError {
    id: Option<String>,
    code: &'static str,
}

enum Msg {
    Audio { chan: Chan, samples: Vec<i16>, at: u128 },
    DeviceLost(Chan),
    /// The stream is no longer valid, but the device may still be there.
    Rebuild(Chan),
    /// Windows says samples were lost before this point.
    Glitch(Chan),
    Pause,
    Resume,
    Stop,
}

/// The open stream, as far as the session loop needs it.
trait Input {
    fn start(&mut self) -> Result<(), String>;
    fn pause(&mut self);
    fn resume(&mut self);
    /// Open it again after `Msg::Rebuild`. The rate the new stream delivers, or
    /// None if that is not possible.
    fn rebuild(&mut self) -> Option<u32>;
}

/// Converts what a stream delivers to the rate the file was begun with, for when
/// a rebuilt stream (a Bluetooth headset switching to hands-free) has another
/// rate. Linear: good enough for speech, and a rare case.
struct Linear {
    /// Input samples per output sample.
    step: f64,
    /// Where the next output sample lies, counted from the carried sample.
    pos: f64,
    carried: Option<i16>,
}

impl Linear {
    fn new(from: u32, to: u32) -> Linear {
        Linear { step: from as f64 / to as f64, pos: 0.0, carried: None }
    }

    fn process(&mut self, input: &[i16]) -> Vec<i16> {
        let mut buf = Vec::with_capacity(input.len() + 1);
        buf.extend(self.carried);
        buf.extend_from_slice(input);
        let mut out = Vec::with_capacity((input.len() as f64 / self.step) as usize + 1);
        while (self.pos as usize) + 1 < buf.len() {
            let i = self.pos as usize;
            let frac = self.pos - i as f64;
            let (a, b) = (buf[i] as f64, buf[i + 1] as f64);
            out.push((a + (b - a) * frac).round() as i16);
            self.pos += self.step;
        }
        if let Some(&last) = buf.last() {
            self.pos -= (buf.len() - 1) as f64;
            self.carried = Some(last);
        }
        out
    }
}

/// One channel of a session: its stream, its file and where it stands.
struct Lane {
    chan: Chan,
    input: Box<dyn Input>,
    /// The rate of the file.
    rate: u32,
    resampler: Option<Linear>,
    device: String,
    file: Option<File>,
    /// Samples in the file, the silence included.
    written: u64,
    /// Loudest sample since the last report.
    peak: u16,
    alive: bool,
    /// Place packets by capture time and fill the holes with silence.
    timeline: bool,
    /// Whether the first packet's timestamp has been checked against the clock.
    checked: bool,
    glitches: u32,
}

impl Lane {
    fn new(chan: Chan, input: Box<dyn Input>, rate: u32, device: String, timeline: bool) -> Lane {
        Lane {
            chan,
            input,
            rate,
            resampler: None,
            device,
            file: None,
            written: 0,
            peak: 0,
            alive: true,
            timeline,
            checked: false,
            glitches: 0,
        }
    }

    fn write(&mut self, samples: &[i16]) -> std::io::Result<()> {
        self.peak = samples.iter().fold(self.peak, |p, s| p.max(s.unsigned_abs()));
        self.written += samples.len() as u64;
        if let Some(file) = self.file.as_mut() {
            // Whole samples in one write, so the reader never sees half of one.
            let chunk: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
            file.write_all(&chunk)?;
        }
        Ok(())
    }

    /// Fill with silence up to sample `index`.
    fn pad_to(&mut self, index: i64) -> std::io::Result<()> {
        let silence = [0i16; 16000];
        while (self.written as i64) < index {
            let n = ((index - self.written as i64) as usize).min(silence.len());
            let peak = self.peak;
            self.write(&silence[..n])?;
            self.peak = peak;
        }
        Ok(())
    }

    /// Where on the shared timeline a moment lies, in this file's samples.
    fn index_of(&self, ns: i128) -> i64 {
        (ns as f64 / 1e9 * self.rate as f64).round() as i64
    }

    fn accept(&mut self, samples: Vec<i16>, place: Option<i64>) -> std::io::Result<()> {
        let samples = match self.resampler.as_mut() {
            Some(resampler) => resampler.process(&samples),
            None => samples,
        };
        let mut from = 0;
        if let Some(place) = place {
            if place > self.written as i64 + self.rate as i64 * GAP_FLOOR_MS / 1000 {
                self.pad_to(place)?;
            } else if self.written == 0 && place < 0 {
                // Older than the start of the recording: the stream's first buffer.
                from = ((-place) as usize).min(samples.len());
            }
        }
        self.write(&samples[from..])
    }
}

/// Where a recording is written. None for the level meter.
struct Sink {
    dir: PathBuf,
    source: &'static str,
    started_at: u64,
    live_text: bool,
    /// A hotkey dictation into another application, not a note.
    dictation: bool,
}

impl Sink {
    fn create(
        dir: PathBuf,
        source: &'static str,
        live_text: bool,
        dictation: bool,
    ) -> std::io::Result<Sink> {
        fs::create_dir_all(&dir)?;
        let started_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        Ok(Sink { dir, source, started_at, live_text, dictation })
    }

    fn attach(&self, lane: &mut Lane) -> std::io::Result<()> {
        lane.file = Some(File::create(self.dir.join(lane.chan.file()))?);
        Ok(())
    }

    /// Replaced in one step, because the backend reads it while we record.
    fn write_meta(&self, lanes: &[Lane], state: &str) -> std::io::Result<()> {
        let mut channels = serde_json::Map::new();
        for lane in lanes {
            channels.insert(
                lane.chan.key().to_string(),
                serde_json::json!({
                    "rate": lane.rate,
                    "device": lane.device,
                    "bytes": (state == "stopped").then_some(lane.written * 2),
                }),
            );
        }
        let meta = serde_json::json!({
            "version": 2,
            "source": self.source,
            "state": state,
            "live_text": self.live_text,
            "dictation": self.dictation,
            "started_at": self.started_at,
            "channels": channels,
        });
        let target = self.dir.join("meta.json");
        let draft = self.dir.join("meta.json.tmp");
        fs::write(&draft, serde_json::to_vec_pretty(&meta)?)?;
        // Windows refuses the rename while a reader has the old file open.
        let mut result = fs::rename(&draft, &target);
        for _ in 0..20 {
            if result.is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
            result = fs::rename(&draft, &target);
        }
        result
    }
}

/// What the loop reports to the outside.
struct Report<'a> {
    status: &'a Mutex<CaptureStatus>,
    on_level: &'a dyn Fn(CaptureStatus),
    /// A channel was lost but the recording goes on.
    on_notice: &'a dyn Fn(&'static str),
    free_bytes: &'a dyn Fn(&Path) -> Option<u64>,
    /// The session clock in nanoseconds, which the packets are stamped with too.
    clock: &'a dyn Fn() -> u128,
}

/// The session loop. Returns why it ended early, if it did. `t0` is the clock
/// when the streams were started.
fn run(
    lanes: &mut [Lane],
    rx: &Receiver<Msg>,
    sink: Option<&Sink>,
    t0: u128,
    report: &Report,
) -> Option<&'static str> {
    let mut paused = false;
    let mut pause_started = 0u128;
    let mut paused_total = 0u128; // clock time spent paused
    let mut end: Option<u128> = None;
    let mut failure = None;
    let mut last_level = Instant::now();
    let mut last_disk_check = Instant::now();
    let timeline = lanes.iter().any(|l| l.timeline);

    // Nanoseconds of recording at clock reading `now`, pauses taken out.
    let elapsed = |now: u128, paused_total: u128| now as i128 - t0 as i128 - paused_total as i128;

    'session: loop {
        // After Stop, take what is already queued and no more.
        let message = if end.is_some() {
            rx.try_recv().map_err(|_| RecvTimeoutError::Disconnected)
        } else {
            rx.recv_timeout(LEVEL_EVERY)
        };
        match message {
            Ok(Msg::Audio { chan, samples, at }) if !paused => {
                let Some(lane) = lanes.iter_mut().find(|l| l.chan == chan && l.alive) else {
                    continue;
                };
                if lane.timeline && !lane.checked {
                    // A stamp from another clock would place everything wrongly:
                    // then append, as a lone microphone does.
                    lane.checked = true;
                    let behind = (report.clock)() as i128 - at as i128;
                    if !(-500_000_000..=5_000_000_000).contains(&behind) {
                        println!("[voicecraft] capture: {} stamps are off the clock by {behind} ns", chan.key());
                        lane.timeline = false;
                    }
                }
                let place = lane
                    .timeline
                    .then(|| lane.index_of(elapsed(at, paused_total)));
                if lane.accept(samples, place).is_err() {
                    failure = Some("write_failed");
                    break;
                }
            }
            Ok(Msg::Audio { .. }) => {}
            Ok(Msg::Glitch(chan)) => {
                if let Some(lane) = lanes.iter_mut().find(|l| l.chan == chan) {
                    lane.glitches += 1;
                }
            }
            Ok(Msg::Pause) => {
                if !paused {
                    paused = true;
                    pause_started = (report.clock)();
                    for lane in lanes.iter_mut().filter(|l| l.alive) {
                        lane.peak = 0;
                        lane.input.pause();
                    }
                }
            }
            Ok(Msg::Resume) => {
                if paused {
                    paused = false;
                    paused_total += (report.clock)().saturating_sub(pause_started);
                    for lane in lanes.iter_mut().filter(|l| l.alive) {
                        lane.input.resume();
                    }
                }
            }
            Ok(Msg::Rebuild(chan)) => {
                let Some(lane) = lanes.iter_mut().find(|l| l.chan == chan && l.alive) else {
                    continue;
                };
                match lane.input.rebuild() {
                    Some(native) => {
                        lane.resampler = (native != lane.rate).then(|| Linear::new(native, lane.rate));
                        if paused {
                            lane.input.pause();
                        }
                    }
                    None => {
                        if let Some(code) = lose(lanes, chan, report) {
                            failure = Some(code);
                            break;
                        }
                    }
                }
            }
            Ok(Msg::DeviceLost(chan)) => {
                if let Some(code) = lose(lanes, chan, report) {
                    failure = Some(code);
                    break;
                }
            }
            Ok(Msg::Stop) => {
                end = Some(if paused { pause_started } else { (report.clock)() });
                for lane in lanes.iter_mut().filter(|l| l.alive) {
                    lane.input.pause();
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break 'session,
        }

        if end.is_none() && last_level.elapsed() >= LEVEL_EVERY {
            last_level = Instant::now();
            let now = {
                let mut status = report.status.lock().unwrap();
                status.paused = paused;
                status.seconds = if timeline {
                    let now = if paused { pause_started } else { (report.clock)() };
                    elapsed(now, paused_total).max(0) as f64 / 1e9
                } else {
                    lanes.iter().map(|l| l.written as f64 / l.rate as f64).fold(0.0, f64::max)
                };
                for lane in lanes.iter() {
                    let level = lane.peak as f32 / 32768.0;
                    match lane.chan {
                        Chan::Mic => status.mic_level = level,
                        Chan::System => status.system_level = level,
                    }
                }
                status.level = status.mic_level.max(status.system_level);
                status.clone()
            };
            for lane in lanes.iter_mut() {
                lane.peak = 0;
            }
            (report.on_level)(now);
        }
        if last_disk_check.elapsed() >= DISK_CHECK_EVERY {
            last_disk_check = Instant::now();
            if let Some(sink) = sink {
                if (report.free_bytes)(&sink.dir).is_some_and(|free| free < MIN_FREE_TO_GO_ON) {
                    failure = Some("disk_full");
                    break;
                }
            }
        }
    }

    // Bring every channel to the same end: loopback usually ends in silence.
    let end = end.unwrap_or(if paused { pause_started } else { (report.clock)() });
    for lane in lanes.iter_mut() {
        if lane.glitches > 0 {
            println!(
                "[voicecraft] capture: {} {} discontinuities in {} samples",
                lane.chan.key(),
                lane.glitches,
                lane.written
            );
        }
        if lane.timeline {
            let index = lane.index_of(elapsed(end, paused_total));
            if lane.pad_to(index).is_err() {
                failure = failure.or(Some("write_failed"));
            }
        }
    }
    {
        let mut status = report.status.lock().unwrap();
        status.seconds = if timeline {
            elapsed(end, paused_total).max(0) as f64 / 1e9
        } else {
            lanes.iter().map(|l| l.written as f64 / l.rate as f64).fold(0.0, f64::max)
        };
        status.level = 0.0;
        status.mic_level = 0.0;
        status.system_level = 0.0;
    }
    if let Some(sink) = sink {
        for lane in lanes.iter() {
            if let Some(file) = &lane.file {
                let _ = file.sync_all();
            }
        }
        if sink.write_meta(lanes, "stopped").is_err() {
            failure = failure.or(Some("write_failed"));
        }
    }
    failure
}

/// A channel's device is gone. If another channel is still recording, keep it
/// and say which one was lost; otherwise the session ends.
fn lose(lanes: &mut [Lane], chan: Chan, report: &Report) -> Option<&'static str> {
    let others = lanes.iter().any(|l| l.chan != chan && l.alive);
    if !others {
        return Some("device_lost");
    }
    if let Some(lane) = lanes.iter_mut().find(|l| l.chan == chan) {
        lane.alive = false;
    }
    (report.on_notice)(chan.lost());
    None
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

struct Handle {
    /// Started by the hotkey (`dictation.rs`): the Transcribe page neither sees
    /// nor controls it.
    dictation: bool,
    tx: Sender<Msg>,
    status: Arc<Mutex<CaptureStatus>>,
    done: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Handle {
    fn running(&self) -> bool {
        !self.done.load(Ordering::SeqCst)
    }

    fn snapshot(&self) -> CaptureStatus {
        self.status.lock().unwrap().clone()
    }

    fn stop(mut self) -> CaptureStatus {
        let _ = self.tx.send(Msg::Stop);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        self.snapshot()
    }
}

/// The one session there can be: a recording, or the level meter.
#[derive(Default)]
pub struct Capture(Mutex<Option<Handle>>);

/// The session clock: QPC, which is also what the packets are stamped with.
#[cfg(windows)]
fn clock_ns() -> u128 {
    use windows_sys::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};

    let (mut count, mut freq) = (0i64, 0i64);
    unsafe {
        QueryPerformanceFrequency(&mut freq);
        QueryPerformanceCounter(&mut count);
    }
    count.max(0) as u128 * 1_000_000_000 / freq.max(1) as u128
}

/// The session clock. On macOS it is the one CoreAudio stamps packets with
/// (`mach_absolute_time`); on Linux `device` converts the stamps to it.
#[cfg(unix)]
fn clock_ns() -> u128 {
    #[cfg(target_os = "macos")]
    const CLOCK: libc::clockid_t = libc::CLOCK_UPTIME_RAW;
    #[cfg(not(target_os = "macos"))]
    const CLOCK: libc::clockid_t = libc::CLOCK_MONOTONIC;

    let mut now = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe { libc::clock_gettime(CLOCK, &mut now) };
    now.tv_sec.max(0) as u128 * 1_000_000_000 + now.tv_nsec.max(0) as u128
}

/// Open the devices on their own thread and start the loop there.
fn spawn(
    app: AppHandle,
    wants: Vec<Want>,
    id: Option<String>,
    live_text: bool,
    dictation: bool,
) -> Result<Handle, String> {
    let (tx, rx) = mpsc::channel();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let source = source_name(&wants);
    let status = Arc::new(Mutex::new(CaptureStatus {
        id: id.clone(),
        source: source.to_string(),
        paused: false,
        seconds: 0.0,
        level: 0.0,
        mic_level: 0.0,
        system_level: 0.0,
        device: String::new(),
        live_text,
    }));
    let done = Arc::new(AtomicBool::new(false));

    let thread = {
        let (tx, status, done) = (tx.clone(), status.clone(), done.clone());
        std::thread::spawn(move || {
            let opened = (|| {
                let several = wants.len() > 1;
                let mut lanes = Vec::new();
                for want in &wants {
                    let (input, info) = device::open(want.chan, want.device.as_deref(), tx.clone())?;
                    // A lone microphone just appends; a loopback has holes, and
                    // two channels have to line up.
                    let timeline = several || want.chan == Chan::System;
                    lanes.push(Lane::new(want.chan, Box::new(input), info.rate, info.name, timeline));
                }
                let sink = match &id {
                    Some(id) => {
                        let sink = Sink::create(recordings_dir().join(id), source, live_text, dictation)
                            .map_err(|error| format!("write_failed: {error}"))?;
                        for lane in lanes.iter_mut() {
                            sink.attach(lane).map_err(|error| format!("write_failed: {error}"))?;
                        }
                        sink.write_meta(&lanes, "recording")
                            .map_err(|error| format!("write_failed: {error}"))?;
                        Some(sink)
                    }
                    None => None,
                };
                let t0 = clock_ns();
                for lane in lanes.iter_mut() {
                    lane.input.start()?;
                }
                Ok::<_, String>((lanes, sink, t0))
            })();
            let (mut lanes, sink, t0) = match opened {
                Ok(opened) => opened,
                Err(error) => {
                    // Nothing was recorded, so leave no folder behind.
                    if let Some(id) = &id {
                        let _ = fs::remove_dir_all(recordings_dir().join(id));
                    }
                    done.store(true, Ordering::SeqCst);
                    let _ = ready_tx.send(Err(error));
                    return;
                }
            };
            status.lock().unwrap().device =
                lanes.iter().map(|l| l.device.as_str()).collect::<Vec<_>>().join(" + ");
            let _ = ready_tx.send(Ok(()));

            // A dictation reports on its own: the Transcribe page listens to these
            // events and would take it for its own recording.
            let level_event = if dictation { "dictation:level" } else { "capture:level" };
            let (levels, notices) = (app.clone(), app.clone());
            let notice_id = id.clone();
            let failure = run(
                &mut lanes,
                &rx,
                sink.as_ref(),
                t0,
                &Report {
                    status: &status,
                    on_level: &move |now| {
                        let _ = levels.emit(level_event, now);
                    },
                    on_notice: &move |code| {
                        let _ = notices.emit(
                            "capture:notice",
                            CaptureError { id: notice_id.clone(), code },
                        );
                    },
                    free_bytes: &free_bytes,
                    clock: &clock_ns,
                },
            );
            drop(lanes);
            done.store(true, Ordering::SeqCst);
            match (failure, id) {
                (Some(code), Some(id)) if dictation => crate::dictation::mic_lost(&app, &id, code),
                (Some(code), id) => {
                    let _ = app.emit("capture:error", CaptureError { id, code });
                }
                _ => {}
            }
        })
    };

    match ready_rx.recv() {
        Ok(Ok(())) => Ok(Handle { dictation, tx, status, done, thread: Some(thread) }),
        Ok(Err(error)) => Err(error),
        Err(_) => Err("capture_failed".to_string()),
    }
}

/// The folder the Python backend keeps its data in, which honours
/// `VOICECRAFT_DATA_DIR` (`setup::data_dir()` itself doesn't, since the runtime
/// lives under it).
pub fn data_root() -> PathBuf {
    std::env::var_os("VOICECRAFT_DATA_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .map(|path| std::path::absolute(&path).unwrap_or(path))
        .unwrap_or_else(setup::data_dir)
}

/// Where recordings live: the same folder the Python backend reads.
pub fn recordings_dir() -> PathBuf {
    data_root().join("recordings")
}

/// Whether something is being recorded right now: a note or a dictation.
pub fn is_recording(app: &AppHandle) -> bool {
    active(&app.state::<Capture>().inner().0.lock().unwrap()).is_some()
}

/// Whether a note is being recorded: the Transcribe page's own recording, which
/// closing the window would end.
pub fn note_recording(app: &AppHandle) -> bool {
    recording(&app.state::<Capture>().inner().0.lock().unwrap()).is_some()
}

/// Finish the file properly when the app closes.
pub fn shutdown(app: &AppHandle) {
    if let Some(handle) = app.state::<Capture>().inner().0.lock().unwrap().take() {
        handle.stop();
    }
}

/// The nearest folder that exists, so free space can be asked before the first
/// recording creates it.
fn existing(path: &Path) -> &Path {
    path.ancestors().find(|p| p.exists()).unwrap_or(path)
}

#[cfg(windows)]
fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let wide: Vec<u16> = existing(path).as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    let ok = unsafe {
        GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut())
    };
    (ok != 0).then_some(free)
}

#[cfg(unix)]
fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;

    let path = std::ffi::CString::new(existing(path).as_os_str().as_bytes()).ok()?;
    let mut stats: libc::statvfs = unsafe { std::mem::zeroed() };
    let ok = unsafe { libc::statvfs(path.as_ptr(), &mut stats) } == 0;
    // What an ordinary user may use, not what is reserved for root. The field
    // types differ between macOS and Linux.
    #[allow(clippy::unnecessary_cast)]
    ok.then(|| stats.f_bavail as u64 * stats.f_frsize as u64)
}

// ---------------------------------------------------------------------------
// Commands. `async`, because opening a device can take a moment.
// ---------------------------------------------------------------------------

#[tauri::command(async)]
pub fn audio_sources() -> Result<AudioSources, String> {
    let (inputs, outputs, system_note) = device::sources()?;
    Ok(AudioSources { inputs, outputs, system_note, free_bytes: free_bytes(&recordings_dir()) })
}

/// Start a recording. `source` is `mic`, `system` or `both`; a device left out
/// means the default one.
#[tauri::command(async)]
pub fn capture_start(
    app: AppHandle,
    state: State<'_, Capture>,
    source: String,
    mic_device: Option<String>,
    system_device: Option<String>,
    live_text: bool,
) -> Result<CaptureStatus, String> {
    let wants = wants(&source, mic_device, system_device)?;
    let mut session = state.0.lock().unwrap();
    let handle = begin(&app, &mut session, wants, live_text, false)?;
    let status = handle.snapshot();
    *session = Some(handle);
    Ok(status)
}

/// Start recording into a new folder, if nothing else is. Takes the level meter
/// out of the way.
fn begin(
    app: &AppHandle,
    session: &mut Option<Handle>,
    wants: Vec<Want>,
    live_text: bool,
    dictation: bool,
) -> Result<Handle, String> {
    if active(session).is_some() {
        return Err("busy".to_string());
    }
    if let Some(meter) = session.take() {
        meter.stop();
    }
    if free_bytes(&recordings_dir()).is_some_and(|free| free < MIN_FREE_TO_START) {
        return Err("disk_full".to_string());
    }
    // The backend takes exactly this form, and builds the path itself.
    let id = uuid::Uuid::new_v4().simple().to_string();
    spawn(app.clone(), wants, Some(id), live_text, dictation)
}

/// The hotkey dictation starts here. Returns the recording's id.
pub fn start_dictation(app: &AppHandle) -> Result<String, String> {
    let mut session = app.state::<Capture>().inner().0.lock().unwrap();
    let handle = begin(app, &mut session, vec![Want { chan: Chan::Mic, device: None }], true, true)?;
    let id = handle.snapshot().id.unwrap_or_default();
    *session = Some(handle);
    Ok(id)
}

/// Stop the dictation's microphone and finish its file. False if none was running.
pub fn stop_dictation(app: &AppHandle) -> bool {
    let mut session = app.state::<Capture>().inner().0.lock().unwrap();
    if !active(&session).is_some_and(|h| h.dictation) {
        return false;
    }
    let status = session.take().map(Handle::stop);
    if let Some(status) = &status {
        println!("[voicecraft] dictation recorded {:.1} s on {}", status.seconds, status.device);
    }
    status.is_some()
}

/// What is recording, whoever started it.
fn active(session: &Option<Handle>) -> Option<&Handle> {
    session.as_ref().filter(|h| h.running() && h.snapshot().id.is_some())
}

/// The note being recorded, if any. A dictation is not one: the Transcribe page
/// can't pause or stop it, nor pick it up as its own.
fn recording(session: &Option<Handle>) -> Option<&Handle> {
    active(session).filter(|h| !h.dictation)
}

#[tauri::command(async)]
pub fn capture_status(state: State<'_, Capture>) -> Option<CaptureStatus> {
    recording(&state.0.lock().unwrap()).map(Handle::snapshot)
}

#[tauri::command(async)]
pub fn capture_pause(state: State<'_, Capture>) {
    if let Some(handle) = recording(&state.0.lock().unwrap()) {
        let _ = handle.tx.send(Msg::Pause);
    }
}

#[tauri::command(async)]
pub fn capture_resume(state: State<'_, Capture>) {
    if let Some(handle) = recording(&state.0.lock().unwrap()) {
        let _ = handle.tx.send(Msg::Resume);
    }
}

/// Stop the recording and finish its file. None if nothing was running.
#[tauri::command(async)]
pub fn capture_stop(state: State<'_, Capture>) -> Option<CaptureStatus> {
    let mut session = state.0.lock().unwrap();
    recording(&session)?;
    session.take().map(Handle::stop)
}

/// Show the level of the chosen devices without recording them.
#[tauri::command(async)]
pub fn capture_monitor(
    app: AppHandle,
    state: State<'_, Capture>,
    source: String,
    mic_device: Option<String>,
    system_device: Option<String>,
) -> Result<(), String> {
    let wants = wants(&source, mic_device, system_device)?;
    let mut session = state.0.lock().unwrap();
    if active(&session).is_some() {
        return Err("busy".to_string());
    }
    if let Some(meter) = session.take() {
        meter.stop();
    }
    *session = Some(spawn(app, wants, None, false, false)?);
    Ok(())
}

#[tauri::command(async)]
pub fn capture_monitor_stop(state: State<'_, Capture>) {
    let mut session = state.0.lock().unwrap();
    if active(&session).is_none() {
        if let Some(meter) = session.take() {
            meter.stop();
        }
    }
}

/// The system's page for which programs may use the microphone. Linux has none.
#[tauri::command]
pub fn open_mic_settings() -> Result<(), String> {
    let (program, page) = if cfg!(windows) {
        ("explorer", "ms-settings:privacy-microphone")
    } else if cfg!(target_os = "macos") {
        ("open", "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
    } else {
        return Err("unsupported".to_string());
    };
    std::process::Command::new(program)
        .arg(page)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// The audio devices
// ---------------------------------------------------------------------------

struct DeviceInfo {
    name: String,
    rate: u32,
}

mod device;

/// Interleaved frames to mono 16-bit.
fn mono<T: Copy>(samples: &[T], channels: usize, to_float: impl Fn(T) -> f32) -> Vec<i16> {
    samples
        .chunks_exact(channels.max(1))
        .map(|frame| {
            let sum: f32 = frame.iter().map(|&s| to_float(s)).sum();
            ((sum / frame.len() as f32).clamp(-1.0, 1.0) * 32767.0) as i16
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    const RATE: u32 = 1000;
    const MS: u128 = 1_000_000;

    struct Fake {
        calls: Rc<RefCell<Vec<&'static str>>>,
        /// What `rebuild` answers.
        rebuilds: Option<u32>,
    }

    impl Input for Fake {
        fn start(&mut self) -> Result<(), String> {
            Ok(())
        }
        fn pause(&mut self) {
            self.calls.borrow_mut().push("pause");
        }
        fn resume(&mut self) {
            self.calls.borrow_mut().push("resume");
        }
        fn rebuild(&mut self) -> Option<u32> {
            self.calls.borrow_mut().push("rebuild");
            self.rebuilds
        }
    }

    fn status() -> Mutex<CaptureStatus> {
        Mutex::new(CaptureStatus {
            id: Some("0".repeat(32)),
            source: "mic".into(),
            paused: false,
            seconds: 0.0,
            level: 0.0,
            mic_level: 0.0,
            system_level: 0.0,
            device: "test".into(),
            live_text: true,
        })
    }

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("voicecraft-capture-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn meta(dir: &Path) -> serde_json::Value {
        serde_json::from_slice(&fs::read(dir.join("meta.json")).unwrap()).unwrap()
    }

    fn lane(chan: Chan, timeline: bool, rebuilds: Option<u32>) -> (Lane, Rc<RefCell<Vec<&'static str>>>) {
        let calls = Rc::new(RefCell::new(Vec::new()));
        let input = Fake { calls: calls.clone(), rebuilds };
        (Lane::new(chan, Box::new(input), RATE, "test".into(), timeline), calls)
    }

    fn samples(file: &[u8]) -> Vec<i16> {
        file.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()
    }

    fn audio(chan: Chan, samples: Vec<i16>, at_ms: u128) -> Msg {
        // The session starts at clock 10_000 ms in these tests.
        Msg::Audio { chan, samples, at: (10_000 + at_ms) * MS }
    }

    /// Run the loop over `messages` and return (why it ended, what each channel
    /// wrote). The session began at clock 10 000 ms; the clock stands at
    /// `10 000 + now_ms` for the whole run, so Stop ends the recording there.
    fn record(
        name: &str,
        mut lanes: Vec<Lane>,
        messages: Vec<Msg>,
        now_ms: u128,
    ) -> (Option<&'static str>, Vec<Vec<i16>>, serde_json::Value, Vec<&'static str>) {
        let dir = folder(name);
        let sink = Sink::create(dir.clone(), "both", true, false).unwrap();
        for lane in lanes.iter_mut() {
            sink.attach(lane).unwrap();
        }
        sink.write_meta(&lanes, "recording").unwrap();
        assert_eq!(meta(&dir)["state"], "recording");
        let (tx, rx) = mpsc::channel();
        for message in messages {
            tx.send(message).unwrap();
        }
        let notices = RefCell::new(Vec::new());
        let status = status();
        let ended = {
            let report = Report {
                status: &status,
                on_level: &|_| {},
                on_notice: &|code| notices.borrow_mut().push(code),
                free_bytes: &|_| None,
                clock: &|| (10_000 + now_ms) * MS,
            };
            run(&mut lanes, &rx, Some(&sink), 10_000 * MS, &report)
        };
        let written: Vec<Vec<i16>> = lanes
            .iter()
            .map(|l| samples(&fs::read(dir.join(l.chan.file())).unwrap()))
            .collect();
        let meta = meta(&dir);
        assert_eq!(meta["state"], "stopped");
        fs::remove_dir_all(dir).unwrap();
        (ended, written, meta, notices.into_inner())
    }

    #[test]
    fn writes_every_sample_but_not_the_paused_ones() {
        let (mic, calls) = lane(Chan::Mic, false, None);
        let (ended, written, meta, _) = record(
            "pause",
            vec![mic],
            vec![
                audio(Chan::Mic, vec![1, 2], 0),
                Msg::Pause,
                audio(Chan::Mic, vec![99], 0),
                Msg::Resume,
                audio(Chan::Mic, vec![-3], 0),
                Msg::Stop,
                // Already on its way when Stop was asked for: still recorded.
                audio(Chan::Mic, vec![4], 0),
            ],
            0,
        );
        assert_eq!(ended, None);
        assert_eq!(written[0], [1, 2, -3, 4]);
        assert_eq!(meta["channels"]["mic"]["bytes"], 8);
        assert_eq!(meta["channels"]["mic"]["rate"], RATE);
        assert_eq!(*calls.borrow(), ["pause", "resume", "pause"]);
    }

    #[test]
    fn a_lost_device_keeps_what_was_recorded() {
        let (mic, _) = lane(Chan::Mic, false, None);
        let (ended, written, ..) = record(
            "lost",
            vec![mic],
            vec![audio(Chan::Mic, vec![7, 8], 0), Msg::DeviceLost(Chan::Mic), audio(Chan::Mic, vec![9], 0)],
            0,
        );
        assert_eq!(ended, Some("device_lost"));
        assert_eq!(written[0], [7, 8]);
    }

    #[test]
    fn an_invalidated_stream_is_rebuilt() {
        let (mic, _) = lane(Chan::Mic, false, Some(RATE));
        let (ended, written, ..) = record(
            "rebuild",
            vec![mic],
            vec![Msg::Rebuild(Chan::Mic), audio(Chan::Mic, vec![1], 0), Msg::Stop],
            0,
        );
        assert_eq!(ended, None);
        assert_eq!(written[0], [1]);

        let (mic, _) = lane(Chan::Mic, false, None);
        let (ended, ..) = record("no-rebuild", vec![mic], vec![Msg::Rebuild(Chan::Mic)], 0);
        assert_eq!(ended, Some("device_lost"));
    }

    #[test]
    fn a_stream_at_another_rate_is_converted() {
        // The file runs at 1000 Hz; the rebuilt stream delivers 2000 Hz.
        let (mic, _) = lane(Chan::Mic, false, Some(2 * RATE));
        let (_, written, ..) = record(
            "rate",
            vec![mic],
            vec![Msg::Rebuild(Chan::Mic), audio(Chan::Mic, vec![0, 100, 200, 300, 400, 500], 0), Msg::Stop],
            0,
        );
        // Half as many samples, the same slope.
        assert_eq!(written[0], [0, 200, 400]);
    }

    #[test]
    fn the_resampler_carries_over_between_blocks() {
        let whole: Vec<i16> = (0..40).map(|i| i * 10).collect();
        let mut one = Linear::new(3, 2);
        let all = one.process(&whole);
        let mut two = Linear::new(3, 2);
        let mut parts = two.process(&whole[..13]);
        parts.extend(two.process(&whole[13..]));
        assert_eq!(parts, all);
        assert_eq!(all.len(), 26);
    }

    #[test]
    fn silence_is_filled_in_by_capture_time() {
        // The system channel hears nothing for 400 ms, then 100 ms of sound.
        let (mic, _) = lane(Chan::Mic, true, None);
        let (system, _) = lane(Chan::System, true, None);
        let (ended, written, ..) = record(
            "gap",
            vec![mic, system],
            vec![
                audio(Chan::Mic, vec![1; 100], 0),
                audio(Chan::System, vec![5; 100], 400),
                audio(Chan::Mic, vec![2; 100], 100),
                audio(Chan::Mic, vec![3; 100], 200),
                Msg::Stop,
            ],
            700,
        );
        assert_eq!(ended, None);
        // 400 ms of silence, the sound, then silence up to the stop at 700 ms.
        assert_eq!(written[1].len(), 700);
        assert!(written[1][..400].iter().all(|&s| s == 0));
        assert!(written[1][400..500].iter().all(|&s| s == 5));
        assert!(written[1][500..].iter().all(|&s| s == 0));
        // The microphone has its 300 ms and is brought to the same end.
        assert_eq!(written[0].len(), 700);
        assert_eq!(&written[0][..3], [1, 1, 1]);
        assert_eq!(written[0][100], 2);
        assert_eq!(written[0][300], 0);
    }

    #[test]
    fn jitter_is_not_a_gap() {
        let (system, _) = lane(Chan::System, true, None);
        let (_, written, ..) = record(
            "jitter",
            vec![system],
            vec![
                audio(Chan::System, vec![1; 100], 0),
                // 30 ms late: below the floor, so no silence is inserted.
                audio(Chan::System, vec![1; 100], 130),
                Msg::Stop,
            ],
            230,
        );
        assert_eq!(written[0].len(), 230);
        assert!(written[0].iter().take(200).all(|&s| s == 1));
    }

    #[test]
    fn a_pause_is_not_filled_with_silence() {
        let (mic, _) = lane(Chan::Mic, true, None);
        let (system, _) = lane(Chan::System, true, None);
        // The clock only has a value per read in `record`, so the pause itself
        // takes no time here; what matters is that audio sent while paused is
        // dropped and nothing is invented after it.
        let (_, written, ..) = record(
            "pause-gap",
            vec![mic, system],
            vec![
                audio(Chan::Mic, vec![1; 100], 0),
                Msg::Pause,
                audio(Chan::Mic, vec![9; 100], 100),
                Msg::Resume,
                audio(Chan::Mic, vec![2; 100], 100),
                Msg::Stop,
            ],
            200,
        );
        assert!(!written[0].contains(&9));
        assert_eq!(written[0].len(), written[1].len());
    }

    #[test]
    fn one_lost_channel_does_not_end_the_recording() {
        let (mic, _) = lane(Chan::Mic, true, None);
        let (system, _) = lane(Chan::System, true, None);
        let (ended, written, _, notices) = record(
            "one-lost",
            vec![mic, system],
            vec![
                audio(Chan::Mic, vec![1; 100], 0),
                Msg::DeviceLost(Chan::Mic),
                audio(Chan::Mic, vec![7; 100], 100),
                audio(Chan::System, vec![5; 100], 200),
                Msg::Stop,
            ],
            400,
        );
        assert_eq!(ended, None);
        assert_eq!(notices, ["mic_lost"]);
        // What the microphone heard is kept; the rest is silence of the same length.
        assert_eq!(written[0].len(), 400);
        assert!(written[0][..100].iter().all(|&s| s == 1));
        assert!(written[0][100..].iter().all(|&s| s == 0));
        assert_eq!(written[1].len(), 400);

        // With nothing left, it ends.
        let (mic, _) = lane(Chan::Mic, true, None);
        let (ended, ..) = record("all-lost", vec![mic], vec![Msg::DeviceLost(Chan::Mic)], 0);
        assert_eq!(ended, Some("device_lost"));
    }

    #[test]
    fn stamps_from_another_clock_are_not_trusted() {
        let (system, _) = lane(Chan::System, true, None);
        let (_, written, ..) = record(
            "foreign-clock",
            vec![system],
            vec![
                // An hour off: placing it would write an hour of silence.
                Msg::Audio { chan: Chan::System, samples: vec![4; 50], at: 4_000_000 * MS },
                Msg::Stop,
            ],
            0,
        );
        assert_eq!(written[0], vec![4; 50]);
    }

    #[test]
    fn channels_are_mixed_down() {
        assert_eq!(mono(&[0.5f32, -0.5, 1.0, 1.0], 2, |s| s), [0, 32767]);
        assert_eq!(mono(&[2.0f32], 1, |s| s), [32767]);
    }

    #[test]
    fn a_source_names_its_channels() {
        let both = wants("both", None, None).unwrap();
        assert_eq!(source_name(&both), "both");
        assert_eq!(source_name(&wants("system", None, None).unwrap()), "system");
        assert_eq!(source_name(&wants("mic", None, None).unwrap()), "mic");
        assert!(wants("speakers", None, None).is_err());
    }
}
