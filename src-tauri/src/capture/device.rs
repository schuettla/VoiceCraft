//! The audio devices, through `cpal`, and what each system needs on top of it.
//!
//! | | microphone | computer audio |
//! |---|---|---|
//! | Windows | an input device | an output device, opened as loopback |
//! | macOS | an input device | the same; `cpal` taps the output (14.6 or newer) |
//! | Linux | a PulseAudio source (PipeWire offers the same) | the "monitor" source of an output |

use std::str::FromStr;
use std::sync::mpsc::Sender;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Data, DeviceId, ErrorKind, SampleFormat, SupportedStreamConfig};

use super::{mono, AudioSource, Chan, DeviceInfo, Input, Msg};

#[cfg(not(windows))]
use follow::Follow;

/// Debug builds only: offer the output devices as microphones, to run real audio
/// through the capture on a PC without one. `VOICECRAFT_CAPTURE_LOOPBACK=1` takes
/// the default output, anything else the output whose name contains it (a silent
/// one a test can play into).
fn mic_is_output() -> bool {
    cfg!(debug_assertions) && std::env::var_os("VOICECRAFT_CAPTURE_LOOPBACK").is_some()
}

/// Debug builds only: `VOICECRAFT_CAPTURE_SYSTEM=<part of a device name>`
/// makes that output the default one for System audio.
fn system_override() -> Option<String> {
    cfg!(debug_assertions)
        .then(|| std::env::var("VOICECRAFT_CAPTURE_SYSTEM").ok())
        .flatten()
        .map(|name| name.to_lowercase())
        .filter(|name| !name.is_empty())
}

/// Whether this channel is read from an output device.
fn from_output(chan: Chan) -> bool {
    chan == Chan::System || mic_is_output()
}

fn name_of(device: &cpal::Device) -> String {
    device
        .description()
        .map(|d| d.name().to_string())
        .unwrap_or_else(|_| "?".to_string())
}

fn named_output(host: &cpal::Host, wanted: &str) -> Option<cpal::Device> {
    host.output_devices()
        .ok()
        .and_then(|mut all| all.find(|d| name_of(d).to_lowercase().contains(wanted)))
}

fn default_device(host: &cpal::Host, chan: Chan) -> Option<cpal::Device> {
    match chan {
        Chan::System => system_override()
            .and_then(|wanted| named_output(host, &wanted))
            .or_else(|| host.default_output_device()),
        Chan::Mic if mic_is_output() => {
            let wanted = std::env::var("VOICECRAFT_CAPTURE_LOOPBACK").unwrap_or_default().to_lowercase();
            if wanted != "1" {
                if let Some(found) = named_output(host, &wanted) {
                    return Some(found);
                }
            }
            host.default_output_device()
        }
        Chan::Mic => host.default_input_device().filter(|device| !is_monitor(device)),
    }
}

/// On Linux every output has a "monitor" source, which `cpal` lists as an input.
/// It is not a microphone, though without one the sound server makes it the
/// default input.
fn is_monitor(device: &cpal::Device) -> bool {
    cfg!(target_os = "linux") && device.id().is_ok_and(|id| id.id().ends_with(".monitor"))
}

/// Why computer audio can't be recorded from this output, as a code for the UI.
#[cfg(target_os = "macos")]
fn refused(device: &cpal::Device) -> Option<&'static str> {
    // `cpal` opens a device that can record as a microphone. A USB headset is one
    // device with both, so it would deliver your voice as the other side's.
    device.supports_input().then_some("system_combined")
}

#[cfg(not(target_os = "macos"))]
fn refused(_device: &cpal::Device) -> Option<&'static str> {
    None
}

/// Why this computer can't record its own audio at all, as a code for the UI.
fn system_problem(host: &cpal::Host) -> Option<&'static str> {
    #[cfg(target_os = "macos")]
    if !macos::can_tap() {
        return Some("system_macos");
    }
    #[cfg(target_os = "linux")]
    if host.id() != cpal::HostId::PulseAudio {
        return Some("system_no_server");
    }
    let _ = host;
    None
}

fn list(host: &cpal::Host, chan: Chan) -> Result<Vec<AudioSource>, String> {
    let devices: Vec<cpal::Device> = if from_output(chan) {
        host.output_devices().map_err(|e| e.to_string())?.collect()
    } else {
        host.input_devices().map_err(|e| e.to_string())?.filter(|d| !is_monitor(d)).collect()
    };
    let preferred = default_device(host, chan).and_then(|d| d.id().ok()).map(|id| id.to_string());
    Ok(devices
        .iter()
        .filter_map(|device| {
            let id = device.id().ok()?.to_string();
            Some(AudioSource {
                default: preferred.as_deref() == Some(id.as_str()),
                name: name_of(device),
                id,
            })
        })
        .collect())
}

type Sources = (Vec<AudioSource>, Vec<AudioSource>, Option<&'static str>);

/// Microphones, the output devices that can be recorded, and why that isn't all
/// of them.
pub fn sources() -> Result<Sources, String> {
    let host = cpal::default_host();
    let inputs = list(&host, Chan::Mic)?;
    if let Some(problem) = system_problem(&host) {
        return Ok((inputs, Vec::new(), Some(problem)));
    }
    let mut outputs = list(&host, Chan::System)?;
    let mut note = None;
    outputs.retain(|output| {
        let device = DeviceId::from_str(&output.id).ok().and_then(|id| host.device_by_id(&id));
        let problem = device.as_ref().and_then(refused);
        note = note.or(problem);
        problem.is_none()
    });
    Ok((inputs, outputs, note))
}

fn code(chan: Chan, kind: ErrorKind, detail: &str) -> String {
    match (kind, chan) {
        (ErrorKind::PermissionDenied, Chan::Mic) => "mic_blocked".to_string(),
        (ErrorKind::DeviceNotAvailable, Chan::Mic) => "no_device".to_string(),
        (ErrorKind::DeviceNotAvailable, Chan::System) => "no_system_device".to_string(),
        (ErrorKind::DeviceBusy, _) => "device_busy".to_string(),
        _ => format!("capture_failed: {detail}"),
    }
}

/// The device to open for `found` and how. On Linux an output is recorded from
/// its monitor source; elsewhere `cpal` opens the output itself.
fn recordable(
    host: &cpal::Host,
    chan: Chan,
    found: &cpal::Device,
) -> Result<(cpal::Device, SupportedStreamConfig), String> {
    let fail = |e: cpal::Error| code(chan, e.kind(), &e.to_string());
    if !from_output(chan) {
        return Ok((found.clone(), found.default_input_config().map_err(fail)?));
    }
    if cfg!(target_os = "linux") {
        let id = found.id().map_err(fail)?;
        let monitor = host
            .device_by_id(&DeviceId::new(id.host(), format!("{}.monitor", id.id())))
            .ok_or_else(|| code(chan, ErrorKind::DeviceNotAvailable, ""))?;
        let config = monitor.default_input_config().map_err(fail)?;
        return Ok((monitor, config));
    }
    Ok((found.clone(), found.default_output_config().map_err(fail)?))
}

/// The sample format to ask for. A sound server converts, so ask it for one we
/// read (its devices often run at 24 bits); elsewhere it is the device's own.
fn format_of(host: &cpal::Host, config: &SupportedStreamConfig) -> SampleFormat {
    #[cfg(target_os = "linux")]
    if host.id() == cpal::HostId::PulseAudio {
        return SampleFormat::F32;
    }
    let _ = host;
    config.sample_format()
}

fn buffer_size(host: &cpal::Host, rate: u32) -> cpal::BufferSize {
    // A second of buffer. Left to itself Windows keeps only a few milliseconds,
    // and samples are lost whenever this thread waits longer for the processor
    // (seconds lost per minute on a loaded machine). The callback still comes
    // every device period.
    if cfg!(windows) {
        return cpal::BufferSize::Fixed(rate);
    }
    // Here the size is how often sound arrives, and left to itself the server
    // sends two seconds at a time. It keeps what we haven't fetched.
    #[cfg(target_os = "linux")]
    if host.id() == cpal::HostId::PulseAudio {
        return cpal::BufferSize::Fixed(rate / 20);
    }
    let _ = host;
    cpal::BufferSize::Default
}

/// When a packet was captured, on the session clock.
#[cfg(not(target_os = "linux"))]
fn stamp(info: &cpal::InputCallbackInfo) -> u128 {
    info.timestamp().capture.as_nanos()
}

/// When a packet was captured, on the session clock. The stamps of this host
/// count from when the stream was made, so only their distance is of use.
#[cfg(target_os = "linux")]
fn stamp(info: &cpal::InputCallbackInfo) -> u128 {
    let times = info.timestamp();
    super::clock_ns().saturating_sub(times.callback.duration_since(times.capture).as_nanos())
}

pub struct StreamInput {
    chan: Chan,
    /// None: whatever the default is, following it when it changes.
    wanted: Option<String>,
    tx: Sender<Msg>,
    stream: std::sync::Arc<cpal::Stream>,
    /// Windows reroutes a default stream by itself.
    #[cfg(not(windows))]
    _follow: Option<Follow>,
}

fn build(
    chan: Chan,
    wanted: Option<&str>,
    tx: Sender<Msg>,
) -> Result<(cpal::Stream, DeviceInfo), String> {
    let host = cpal::default_host();
    if chan == Chan::System {
        if let Some(problem) = system_problem(&host) {
            return Err(problem.to_string());
        }
    }
    let found = match wanted {
        Some(id) => DeviceId::from_str(id).ok().and_then(|id| host.device_by_id(&id)),
        None => default_device(&host, chan),
    }
    .ok_or_else(|| code(chan, ErrorKind::DeviceNotAvailable, ""))?;
    if from_output(chan) {
        if let Some(problem) = refused(&found) {
            return Err(problem.to_string());
        }
    }
    let (device, supported) = recordable(&host, chan, &found)?;
    let format = format_of(&host, &supported);
    if !matches!(
        format,
        SampleFormat::F32 | SampleFormat::I16 | SampleFormat::I32 | SampleFormat::U16
    ) {
        return Err(format!("capture_failed: unsupported sample format {format}"));
    }
    let mut config = supported.config();
    config.buffer_size = buffer_size(&host, config.sample_rate);
    let channels = config.channels as usize;
    // Off Windows a default device that goes away is replaced by the new default.
    let replaceable = !cfg!(windows) && wanted.is_none();
    let (audio, errors) = (tx.clone(), tx);
    let stream = device
        .build_input_stream_raw(
            config,
            format,
            move |data: &Data, info: &cpal::InputCallbackInfo| {
                let samples = match data.sample_format() {
                    SampleFormat::F32 => data.as_slice::<f32>().map(|s| mono(s, channels, |v| v)),
                    SampleFormat::I16 => data
                        .as_slice::<i16>()
                        .map(|s| mono(s, channels, |v| v as f32 / 32768.0)),
                    SampleFormat::I32 => data
                        .as_slice::<i32>()
                        .map(|s| mono(s, channels, |v| v as f32 / 2_147_483_648.0)),
                    SampleFormat::U16 => data
                        .as_slice::<u16>()
                        .map(|s| mono(s, channels, |v| (v as f32 - 32768.0) / 32768.0)),
                    _ => None,
                };
                if let Some(samples) = samples {
                    let _ = audio.send(Msg::Audio { chan, samples, at: stamp(info) });
                }
            },
            move |error| match error.kind() {
                ErrorKind::Xrun => {
                    let _ = errors.send(Msg::Glitch(chan));
                }
                // A rerouted default device: the stream carries on.
                ErrorKind::RealtimeDenied | ErrorKind::DeviceChanged => {}
                ErrorKind::StreamInvalidated => {
                    let _ = errors.send(Msg::Rebuild(chan));
                }
                _ if replaceable => {
                    let _ = errors.send(Msg::Rebuild(chan));
                }
                _ => {
                    let _ = errors.send(Msg::DeviceLost(chan));
                }
            },
            None,
        )
        .map_err(|e| code(chan, e.kind(), &e.to_string()))?;
    let info = DeviceInfo { name: name_of(&found), rate: config.sample_rate };
    Ok((stream, info))
}

pub fn open(
    chan: Chan,
    wanted: Option<&str>,
    tx: Sender<Msg>,
) -> Result<(StreamInput, DeviceInfo), String> {
    // Without permission macOS records silence instead of failing.
    #[cfg(target_os = "macos")]
    if chan == Chan::Mic && !macos::may_use_microphone() {
        return Err("mic_blocked".to_string());
    }
    let (stream, info) = build(chan, wanted, tx.clone())?;
    Ok((
        StreamInput {
            chan,
            wanted: wanted.map(str::to_string),
            #[cfg(not(windows))]
            _follow: wanted.is_none().then(|| Follow::new(chan, tx.clone())),
            tx,
            stream: std::sync::Arc::new(stream),
        },
        info,
    ))
}

impl StreamInput {
    #[cfg(not(target_os = "linux"))]
    fn play(&self) -> Result<(), cpal::Error> {
        self.stream.play()
    }

    /// The server's host waits for the first sound to arrive. Should none come,
    /// that must not hold up the session: the stream is running all the same.
    #[cfg(target_os = "linux")]
    fn play(&self) -> Result<(), cpal::Error> {
        let (tx, rx) = std::sync::mpsc::channel();
        let stream = self.stream.clone();
        std::thread::spawn(move || tx.send(stream.play()));
        rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or(Ok(()))
    }
}

impl Input for StreamInput {
    fn start(&mut self) -> Result<(), String> {
        self.play().map_err(|e| code(self.chan, e.kind(), &e.to_string()))
    }

    fn pause(&mut self) {
        let _ = self.stream.pause();
    }

    fn resume(&mut self) {
        let _ = self.play();
    }

    fn rebuild(&mut self) -> Option<u32> {
        // After a headset is unplugged, the system takes a moment to name the
        // new default. Windows does that before it tells us.
        let attempts = if cfg!(windows) { 1 } else { 10 };
        for attempt in 0..attempts {
            if attempt > 0 {
                std::thread::sleep(std::time::Duration::from_millis(200));
            }
            let Ok((stream, info)) = build(self.chan, self.wanted.as_deref(), self.tx.clone()) else {
                continue;
            };
            self.stream = std::sync::Arc::new(stream);
            if self.play().is_ok() {
                return Some(info.rate);
            }
        }
        None
    }
}

/// Notices when the default device has changed. Neither CoreAudio nor PulseAudio
/// moves a recording along: it would go on with the old device, in silence.
#[cfg(not(windows))]
mod follow {
    use std::sync::mpsc::{self, RecvTimeoutError, Sender};
    use std::time::Duration;

    use cpal::traits::DeviceTrait;

    use super::{default_device, Chan, Msg};

    const EVERY: Duration = Duration::from_secs(1);

    /// Ends its thread when dropped.
    pub struct Follow(#[allow(dead_code)] Sender<()>);

    impl Follow {
        pub fn new(chan: Chan, tx: Sender<Msg>) -> Follow {
            let (alive, ended) = mpsc::channel();
            std::thread::spawn(move || {
                let host = cpal::default_host();
                let now = || default_device(&host, chan).and_then(|d| d.id().ok());
                let mut known = now();
                while ended.recv_timeout(EVERY) == Err(RecvTimeoutError::Timeout) {
                    // None: between two devices, or the sound server is away.
                    let Some(current) = now() else { continue };
                    if known.as_ref() != Some(&current) {
                        known = Some(current);
                        if tx.send(Msg::Rebuild(chan)).is_err() {
                            break;
                        }
                    }
                }
            });
            Follow(alive)
        }
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{c_char, c_int, c_void};
    use std::sync::mpsc;
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2::{class, msg_send};
    use objc2_foundation::{ns_string, NSOperatingSystemVersion, NSProcessInfo};

    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {}

    /// Whether this macOS can record what an output plays.
    pub fn can_tap() -> bool {
        NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(NSOperatingSystemVersion {
            majorVersion: 14,
            minorVersion: 6,
            patchVersion: 0,
        })
    }

    /// Whether we may use the microphone. Asks the first time, and waits for the
    /// answer.
    pub fn may_use_microphone() -> bool {
        const NOT_DETERMINED: isize = 0;
        const AUTHORIZED: isize = 3;

        let capture = class!(AVCaptureDevice);
        let audio = ns_string!("soun"); // AVMediaTypeAudio
        let status: isize = unsafe { msg_send![capture, authorizationStatusForMediaType: audio] };
        if status != NOT_DETERMINED {
            return status == AUTHORIZED;
        }
        let (tx, rx) = mpsc::channel();
        let answer = RcBlock::new(move |granted: Bool| {
            let _ = tx.send(granted.as_bool());
        });
        let _: () = unsafe {
            msg_send![capture, requestAccessForMediaType: audio, completionHandler: &*answer]
        };
        rx.recv_timeout(Duration::from_secs(120)).unwrap_or(false)
    }

    // The two functions that tap an output came with macOS 14.2. `cpal` links them
    // directly, and then the app would not even start on an older macOS. Defined
    // here they satisfy the linker, and are looked up in CoreAudio when called.

    type OsStatus = i32;
    const UNIMPLEMENTED: OsStatus = -4; // kAudio_UnimplementedError

    fn core_audio(name: &std::ffi::CStr) -> *mut c_void {
        extern "C" {
            fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
            fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
        }
        const RTLD_LAZY: c_int = 1;
        unsafe {
            let library = dlopen(c"/System/Library/Frameworks/CoreAudio.framework/CoreAudio".as_ptr(), RTLD_LAZY);
            if library.is_null() {
                return std::ptr::null_mut();
            }
            dlsym(library, name.as_ptr())
        }
    }

    #[no_mangle]
    unsafe extern "C-unwind" fn AudioHardwareCreateProcessTap(
        description: *mut c_void,
        tap: *mut u32,
    ) -> OsStatus {
        let found = core_audio(c"AudioHardwareCreateProcessTap");
        if found.is_null() {
            return UNIMPLEMENTED;
        }
        let call: unsafe extern "C-unwind" fn(*mut c_void, *mut u32) -> OsStatus =
            std::mem::transmute(found);
        call(description, tap)
    }

    #[no_mangle]
    unsafe extern "C-unwind" fn AudioHardwareDestroyProcessTap(tap: u32) -> OsStatus {
        let found = core_audio(c"AudioHardwareDestroyProcessTap");
        if found.is_null() {
            return UNIMPLEMENTED;
        }
        let call: unsafe extern "C-unwind" fn(u32) -> OsStatus = std::mem::transmute(found);
        call(tap)
    }
}
