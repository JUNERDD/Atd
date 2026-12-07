use super::{
    super::capture::texture::Device,
    super::hotkeys::keyboard_handoff::on_input_desktop,
    clock::Clock,
    encoding::Encoding,
    frames::{Live, Selected},
    mf_writer::Writer,
    wasapi_audio::{Audio, Endpoints, Failure as AudioFailure, Options, State as AudioState},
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
    Win32::{
        Foundation::{E_ABORT, E_ACCESSDENIED},
        System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize},
    },
    core::Error,
};

pub(super) const RUN: u8 = 0;
const PAUSE: u8 = 1;
const STOP: u8 = 2;
const CANCEL: u8 = 3;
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

pub(super) type Outcome = Result<Option<TempPath>, Failure>;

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
    ) -> std::io::Result<Self> {
        let command = Arc::new(AtomicU8::new(RUN));
        let state = Arc::new(Mutex::new(State::Starting));
        let started = Arc::new(AtomicBool::new(false));
        let recording = Control {
            command: command.clone(),
            state: state.clone(),
            started: started.clone(),
            wake,
        };
        let (output, outcome) = mpsc::sync_channel(1);
        let thread = thread::Builder::new()
            .name("atd-recording".into())
            .spawn(move || {
                let result = run(item, options, &recording);
                drop(microphone);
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
}

impl Control {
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
    pub audio: Option<Audio>,
}

impl Segment {
    fn start(
        source: &Selected,
        device: &Device,
        thread: &thread::Thread,
        options: Options,
        endpoints: &mut Endpoints,
        control: &Control,
    ) -> Result<Option<Self>, Failure> {
        if !on_input_desktop() {
            return Err(Failure::ScreenPermission);
        }
        let allowed = || control.command() == RUN && !source.closed() && on_input_desktop();
        let audio = Audio::start(
            options,
            endpoints,
            &allowed,
            !control.started.load(Ordering::Acquire),
        )
        .map_err(audio_error)?;
        if !allowed() {
            return Ok(None);
        }
        let frames = source.open(device, thread).map_err(screen_error)?;
        control.started.store(true, Ordering::Release);
        control.status(State::Recording(
            audio
                .as_ref()
                .map_or_else(AudioState::default, Audio::state),
        ));
        Ok(Some(Self { frames, audio }))
    }
}

fn run(item: GraphicsCaptureItem, options: Options, control: &Control) -> Outcome {
    let _mta = Mta::open()?;
    if !on_input_desktop() || control.command() != RUN {
        return Ok(None);
    }
    let selected = Selected::new(item, &thread::current()).map_err(screen_error)?;
    let device = Device::new().map_err(screen_error)?;
    let (width, height) = selected.dimensions();
    let path = tempfile::Builder::new()
        .prefix("atd-recording-")
        .suffix(".mp4")
        .tempfile()
        .map_err(|_| Failure::Storage)?
        .into_temp_path();
    let writer = Writer::open(&path, width, height, options.any()).map_err(|_| Failure::Encoder)?;
    let mut encoding = Encoding::new(writer, width, height);
    let mut clock = Clock::default();
    let mut active = None::<Segment>;
    let mut endpoints = Endpoints::default();
    let mut desktop_at = Instant::now();
    let mut first_frame_by = Instant::now() + PREPARE_LIMIT;
    let thread = thread::current();
    loop {
        let now = Instant::now();
        match control.command() {
            CANCEL => return Ok(None),
            STOP => break,
            PAUSE => {
                if selected.closed() {
                    return Err(Failure::SourceLost);
                }
                clock.pause(now);
                if let Some(mut segment) = active.take() {
                    encoding.flush_audio(&mut segment, clock.timeline(now))?;
                }
                encoding.frame.take();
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
            if !on_input_desktop() {
                return Err(Failure::ScreenPermission);
            }
            desktop_at = now + DESKTOP_POLL;
        }
        if active.is_none() {
            active = Segment::start(
                &selected,
                &device,
                &thread,
                options,
                &mut endpoints,
                control,
            )?;
            clock.resume(Instant::now());
            first_frame_by = Instant::now() + PREPARE_LIMIT;
        }
        if let Some(segment) = active.as_mut() {
            let elapsed = clock.timeline(Instant::now());
            if !encoding.step(segment, &device, &selected, elapsed, control)?
                && Instant::now() >= first_frame_by
            {
                return Err(Failure::SourceLost);
            }
        }
        thread::park_timeout(Duration::from_millis(8));
    }
    if let Some(mut segment) = active.take() {
        encoding.flush_audio(&mut segment, clock.timeline(Instant::now()))?;
    }
    if encoding.video_time == 0 {
        return Ok(None);
    }
    control.status(State::Finishing);
    encoding.writer.finish().map_err(|_| Failure::Encoder)?;
    if control.command() == CANCEL {
        return Ok(None);
    }
    Ok(Some(path))
}

pub(super) fn screen_error(error: Error) -> Failure {
    match error.code() {
        E_ACCESSDENIED => Failure::ScreenPermission,
        E_ABORT => Failure::SourceLost,
        _ => Failure::Encoder,
    }
}
pub(super) fn audio_error(error: AudioFailure) -> Failure {
    match error {
        AudioFailure::MicrophonePermission => Failure::MicrophonePermission,
        AudioFailure::SystemPermission => Failure::SystemPermission,
        AudioFailure::AudioUnavailable => Failure::AudioUnavailable,
    }
}
