use super::{
    super::capture::texture::Device,
    super::hotkeys::keyboard_handoff::on_input_desktop,
    audio_driver::Driver as AudioDriver,
    commands::{Commands, PAUSE, RUN, STOP},
    encoding::Encoding,
    frames::{Live, Selected},
    mf_writer::Writer,
    wasapi_audio::{Options, State as AudioState},
};
use crate::win32::apartment::ComMta;
use ai_win_core::capabilities::arbiter::Lease;
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tempfile::TempPath;
use windows::Graphics::Capture::GraphicsCaptureItem;

pub(super) use super::commands::CANCEL;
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
    command: Arc<Commands>,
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
        let command = Arc::new(Commands::default());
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
        if self.command.read().mode == STOP {
            return State::Finishing;
        }
        *self.state.lock().expect("Recording status")
    }

    pub fn pause(&self, value: bool) {
        self.command
            .set(if value { PAUSE } else { RUN }, Instant::now());
        self.thread.thread().unpark();
    }

    pub fn stop(&self) {
        self.command.set(STOP, Instant::now());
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
        self.command.set(CANCEL, Instant::now());
        self.thread.thread().unpark();
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.cancel();
    }
}

pub(super) struct Control {
    command: Arc<Commands>,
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

    pub fn running(&self, epoch: u64) -> bool {
        self.command.running(epoch)
    }

    pub fn command(&self) -> u8 {
        self.command.read().mode
    }
}

pub(super) struct Segment {
    pub frames: Live,
    pub epoch: u64,
    _power: Option<crate::lifecycle::sleep_guard::PowerRequestGuard>,
}

impl Segment {
    fn start(
        source: &Selected,
        device: &Device,
        thread: &thread::Thread,
        audio: Option<&AudioDriver>,
        control: &Control,
        epoch: u64,
    ) -> Result<Option<(Self, AudioState)>, Failure> {
        control.require_capture()?;
        let allowed = || control.running(epoch) && !source.closed() && control.capture_permitted();
        let state = if let Some(audio) = audio {
            let Some(state) = audio.begin(epoch, &allowed).map_err(audio_error)? else {
                return Ok(None);
            };
            state
        } else {
            AudioState::default()
        };
        let frame_pool = allowed()
            .then(|| source.open(device, thread))
            .transpose()
            .map_err(screen_error)?;
        let Some(frames) = frame_pool.filter(|_| allowed()) else {
            if let Some(audio) = audio {
                audio.pause();
            }
            return Ok(None);
        };
        let power =
            crate::lifecycle::sleep_guard::PowerRequestGuard::acquire("Atd screen recording", true)
                .ok();
        Ok(Some((
            Self {
                frames,
                epoch,
                _power: power,
            },
            state,
        )))
    }
}

fn run(
    item: GraphicsCaptureItem,
    options: Options,
    microphone: Option<Lease>,
    control: &Control,
) -> Outcome {
    let _mta = ComMta::enter().map_err(|_| Failure::Encoder)?;
    if !control.capture_permitted() || control.command() >= STOP {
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
    let mut active = None::<Segment>;
    let audio = AudioDriver::open(
        options,
        microphone,
        control.capture_life.clone(),
        control.command.clone(),
    )
    .map_err(|_| Failure::AudioUnavailable)?;
    let mut desktop_at = Instant::now();
    let mut first_frame_by = Instant::now() + PREPARE_LIMIT;
    let thread = thread::current();
    let end = loop {
        let now = Instant::now();
        if !control.capture_life.load(Ordering::Acquire) {
            return Ok(None);
        }
        let command = control.command.take_cut();
        if command.mode == CANCEL {
            return Ok(None);
        }
        if let Some(cut) = command.cut
            && active.take().is_some()
        {
            if let Some(audio) = &audio {
                audio.pause();
            }
            encoding.flush_audio(audio.as_ref(), cut, control)?;
        }
        match command.mode {
            STOP => break control.command.timeline(now),
            PAUSE => {
                if selected.closed() {
                    return Err(Failure::SourceLost);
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
            let opened = Segment::start(
                &selected,
                &device,
                &thread,
                audio.as_ref(),
                control,
                command.epoch,
            )?;
            let wall = Instant::now();
            if let Some((segment, state)) = opened
                && let Some(elapsed) = control.command.source_ready(segment.epoch, wall)
            {
                encoding.begin_segment(wall, elapsed, audio.as_ref());
                control.started.store(true, Ordering::Release);
                control.status(State::Recording(state));
                active = Some(segment);
            }
            first_frame_by = Instant::now() + PREPARE_LIMIT;
        }
        if let Some(segment) = active.as_mut() {
            let elapsed = control.command.timeline(Instant::now());
            if !encoding.step(segment, &device, audio.as_ref(), elapsed, control)?
                && Instant::now() >= first_frame_by
            {
                return Err(Failure::SourceLost);
            }
        }
        thread::park_timeout(Duration::from_millis(8));
    };
    drop(active);
    if encoding.video_time == 0 {
        return Ok(None);
    }
    control.require_capture()?;
    control.status(State::Finishing);
    encoding.finish_video(end, control)?;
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
