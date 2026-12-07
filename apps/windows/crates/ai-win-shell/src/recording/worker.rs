use super::{
    super::capture::texture::Device,
    super::hotkeys::keyboard_handoff::on_input_desktop,
    audio_driver::Driver as AudioDriver,
    clock::Clock,
    encoding::Encoding,
    frames::{Live, Selected},
    mf_writer::Writer,
    wasapi_audio::{Options, State as AudioState},
};
use ai_win_core::capabilities::arbiter::Lease;
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, Ordering},
        mpsc::{self, Receiver},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tempfile::TempPath;
use windows::{
    Graphics::Capture::GraphicsCaptureItem,
    Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize},
};

pub(super) const RUN: u8 = 0;
const PAUSE: u8 = 1;
const STOP: u8 = 2;
pub(super) const CANCEL: u8 = 3;
const PREPARE_LIMIT: Duration = Duration::from_secs(4);
const DESKTOP_POLL: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum State {
    Starting,
    Recording(AudioState),
    Paused,
    Finishing,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Failure {
    SourceLost,
    ScreenPermission,
    MicrophonePermission,
    SystemPermission,
    AudioUnavailable,
    Encoder,
    Storage,
}

pub(super) type Outcome = Result<Option<Recorded>, Failure>;

pub(super) struct Recorded {
    pub video: TempPath,
    pub keyframes: Vec<TempPath>,
}

pub(super) struct Worker {
    command: Arc<AtomicU8>,
    state: Arc<Mutex<State>>,
    started: Arc<AtomicBool>,
    thread: JoinHandle<()>,
    pub outcome: Receiver<Outcome>,
}

impl Worker {
    pub fn start(
        item: GraphicsCaptureItem,
        options: Options,
        screen: Lease,
        microphone: Option<Lease>,
        wake: Arc<dyn Fn() + Send + Sync>,
        capture_life: Arc<AtomicBool>,
    ) -> std::io::Result<Self> {
        let command = Arc::new(AtomicU8::new(RUN));
        let state = Arc::new(Mutex::new(State::Starting));
        let started = Arc::new(AtomicBool::new(false));
        let recording = Control {
            command: command.clone(),
            state: state.clone(),
            started: started.clone(),
            wake,
            capture_life,
        };
        let (output, outcome) = mpsc::sync_channel(1);
        let thread = thread::Builder::new()
            .name("atd-recording".into())
            .spawn(move || {
                let result = run(item, options, microphone, &recording);
                drop(screen);
                let _ = output.send(result);
                (recording.wake)();
            })?;
        Ok(Self {
            command,
            state,
            started,
            thread,
            outcome,
        })
    }

    pub fn did_start(&self) -> bool {
        self.started.load(Ordering::Acquire)
    }

    pub fn state(&self) -> State {
        *self.state.lock().expect("Recording status")
    }

    pub fn pause(&self, value: bool) {
        let _ = self
            .command
            .try_update(Ordering::AcqRel, Ordering::Acquire, |old| {
                (old <= PAUSE).then_some(if value { PAUSE } else { RUN })
            });
        self.thread.thread().unpark();
    }

    pub fn stop(&self) {
        self.command.fetch_max(STOP, Ordering::AcqRel);
        self.thread.thread().unpark();
    }

    pub fn cancel_and_wait(&self) {
        self.cancel();
        // Native shutdown usually completes on the next worker turn. The shell remains able to
        // exit if a driver is still completing an outstanding COM call.
        if !self.thread.is_finished() {
            let _ = self.outcome.recv_timeout(Duration::from_millis(150));
        }
    }

    pub fn cancel(&self) {
        self.command.store(CANCEL, Ordering::Release);
        self.thread.thread().unpark();
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.cancel();
    }
}

pub(super) struct Control {
    command: Arc<AtomicU8>,
    state: Arc<Mutex<State>>,
    started: Arc<AtomicBool>,
    wake: Arc<dyn Fn() + Send + Sync>,
    capture_life: Arc<AtomicBool>,
}

impl Control {
    pub fn capture_permitted(&self) -> bool {
        self.capture_life.load(Ordering::Acquire) && on_input_desktop()
    }

    pub fn require_capture(&self) -> Result<(), Failure> {
        self.capture_permitted()
            .then_some(())
            .ok_or(Failure::ScreenPermission)
    }

    pub fn status(&self, next: State) {
        let mut current = self.state.lock().expect("Recording status");
        if *current != next {
            *current = next;
            (self.wake)();
        }
    }

    pub fn command(&self) -> u8 {
        self.command.load(Ordering::Acquire)
    }
}

struct Mta;
impl Mta {
    fn open() -> Result<Self, Failure> {
        // SAFETY: The dedicated worker has not initialized COM; the guard balances initialization.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }.map_err(|_| Failure::Encoder)?;
        Ok(Self)
    }
}
impl Drop for Mta {
    fn drop(&mut self) {
        // SAFETY: The worker owns the matching successful initialization.
        unsafe { CoUninitialize() };
    }
}

pub(super) struct Segment {
    pub frames: Live,
}

impl Segment {
    fn start(
        source: &Selected,
        device: &Device,
        thread: &thread::Thread,
        audio: Option<&AudioDriver>,
        control: &Control,
    ) -> Result<Option<Self>, Failure> {
        control.require_capture()?;
        let allowed =
            || control.command() == RUN && !source.closed() && control.capture_permitted();
        let state = if let Some(audio) = audio {
            let Some(state) = audio.begin(&allowed).map_err(audio_error)? else {
                return Ok(None);
            };
            state
        } else {
            AudioState::default()
        };
        if !allowed() {
            if let Some(audio) = audio {
                audio.pause();
            }
            return Ok(None);
        }
        let frames = source.open(device, thread).map_err(screen_error)?;
        control.started.store(true, Ordering::Release);
        control.status(State::Recording(state));
        Ok(Some(Self { frames }))
    }
}

fn run(
    item: GraphicsCaptureItem,
    options: Options,
    microphone: Option<Lease>,
    control: &Control,
) -> Outcome {
    let _mta = Mta::open()?;
    if !control.capture_permitted() || control.command() != RUN {
        return Ok(None);
    }
    let selected = Selected::new(item, &thread::current()).map_err(screen_error)?;
    control.require_capture()?;
    let device = Device::new().map_err(screen_error)?;
    let (width, height) = selected.dimensions();
    let path = tempfile::Builder::new()
        .prefix("atd-recording-")
        .suffix(".mp4")
        .tempfile()
        .map_err(|_| Failure::Storage)?
        .into_temp_path();
    control.require_capture()?;
    let writer = Writer::open(&path, width, height, options.any()).map_err(|_| Failure::Encoder)?;
    let mut encoding = Encoding::new(writer, width, height);
    let mut clock = Clock::default();
    let mut active = None::<Segment>;
    let audio = AudioDriver::open(options, microphone, control.capture_life.clone())
        .map_err(|_| Failure::AudioUnavailable)?;
    let mut desktop_at = Instant::now();
    let mut first_frame_by = Instant::now() + PREPARE_LIMIT;
    let thread = thread::current();
    loop {
        let now = Instant::now();
        if !control.capture_life.load(Ordering::Acquire) {
            return Ok(None);
        }
        match control.command() {
            CANCEL => return Ok(None),
            STOP => break,
            PAUSE => {
                if selected.closed() {
                    return Err(Failure::SourceLost);
                }
                clock.pause(now);
                if active.take().is_some() {
                    if let Some(audio) = audio.as_ref() {
                        audio.pause();
                    }
                    encoding.flush_audio(audio.as_ref(), clock.timeline(now), control)?;
                }
                control.status(State::Paused);
                thread::park_timeout(DESKTOP_POLL);
                continue;
            }
            _ => {}
        }
        if selected.closed() {
            return Err(Failure::SourceLost);
        }
        if now >= desktop_at {
            if !control.capture_permitted() {
                return Err(Failure::ScreenPermission);
            }
            desktop_at = now + DESKTOP_POLL;
        }
        if active.is_none() {
            active = Segment::start(&selected, &device, &thread, audio.as_ref(), control)?;
            let started = Instant::now();
            if active.is_some() {
                clock.resume(started);
                encoding.begin_segment(clock.timeline(started));
            }
            first_frame_by = Instant::now() + PREPARE_LIMIT;
        }
        if let Some(segment) = active.as_mut() {
            let elapsed = clock.timeline(Instant::now());
            if !encoding.step(segment, &device, audio.as_ref(), elapsed, control)?
                && Instant::now() >= first_frame_by
            {
                return Err(Failure::SourceLost);
            }
        }
        thread::park_timeout(Duration::from_millis(8));
    }
    if active.take().is_some() {
        if let Some(audio) = audio.as_ref() {
            audio.pause();
        }
        encoding.flush_audio(audio.as_ref(), clock.timeline(Instant::now()), control)?;
    }
    if encoding.video_time == 0 {
        return Ok(None);
    }
    control.require_capture()?;
    control.status(State::Finishing);
    let keyframes = encoding.finish(control)?;
    if control.command() == CANCEL || !control.capture_permitted() {
        return Ok(None);
    }
    Ok(Some(Recorded {
        video: path,
        keyframes,
    }))
}

pub(super) use super::worker_errors::{audio_error, screen_error};
