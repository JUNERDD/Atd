use super::{
    super::hotkeys::keyboard_handoff::on_input_desktop,
    commands::Commands,
    endpoint_permit::DriverTicket,
    pcm::Queue,
    qpc::Reference,
    wasapi_audio::{Audio, Endpoints, Failure, Options, State},
};
use ai_win_core::capabilities::arbiter::Lease;
use std::{
    cell::Cell,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, Thread},
    time::{Duration, Instant},
};
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};

const BLOCK: Duration = Duration::from_millis(10);
const AUDIO_START: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy)]
enum Status {
    Ready(State),
    Failed(Failure),
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Segment {
    id: u64,
    command_epoch: u64,
}

struct Shared {
    segment: Mutex<Option<Segment>>,
    command: Arc<Commands>,
    quit: AtomicBool,
    capture_life: Arc<AtomicBool>,
    status: Mutex<Option<(u64, Status, Instant)>>,
    packets: Queue,
}

impl Shared {
    fn current(&self) -> Option<Segment> {
        *self.segment.lock().expect("Recording audio segment")
    }

    fn live(&self, segment: Segment) -> bool {
        self.current() == Some(segment)
            && self.command.running(segment.command_epoch)
            && !self.quit.load(Ordering::Acquire)
            && self.capture_life.load(Ordering::Acquire)
            && on_input_desktop()
    }

    fn status(&self, segment: Segment, status: Status) {
        if self.live(segment) {
            *self.status.lock().expect("Recording audio status") =
                Some((segment.id, status, Instant::now()));
        }
    }
}

pub(super) struct Driver {
    shared: Arc<Shared>,
    thread: Thread,
    next: Cell<u64>,
}

impl Driver {
    pub fn open(
        options: Options,
        microphone: Option<Lease>,
        capture_life: Arc<AtomicBool>,
        command: Arc<Commands>,
    ) -> std::io::Result<Option<Self>> {
        if !options.any() {
            return Ok(None);
        }
        let ticket = DriverTicket::acquire().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::WouldBlock, "Audio drivers are occupied")
        })?;
        let shared = Arc::new(Shared {
            segment: Mutex::new(None),
            command,
            quit: AtomicBool::new(false),
            capture_life,
            status: Mutex::new(None),
            packets: Queue::default(),
        });
        let driver = shared.clone();
        let worker = thread::Builder::new()
            .name("atd-audio-driver".into())
            .spawn(move || {
                let _ticket = ticket;
                let _microphone = microphone;
                run(&driver, options);
            })?;
        Ok(Some(Self {
            shared,
            thread: worker.thread().clone(),
            next: Cell::new(0),
        }))
    }

    pub fn begin(&self, epoch: u64, allowed: &impl Fn() -> bool) -> Result<Option<State>, Failure> {
        let id = self
            .next
            .get()
            .checked_add(1)
            .expect("Recording audio generation");
        self.next.set(id);
        self.shared.packets.begin(id);
        *self.shared.segment.lock().expect("Recording audio segment") = Some(Segment {
            id,
            command_epoch: epoch,
        });
        self.thread.unpark();
        let end = Instant::now() + AUDIO_START;
        while allowed() && Instant::now() < end {
            if let Some(status) = self.status() {
                return status.map(Some);
            }
            thread::park_timeout(BLOCK);
        }
        self.pause();
        if allowed() {
            Err(Failure::AudioUnavailable)
        } else {
            Ok(None)
        }
    }

    fn status(&self) -> Option<Result<State, Failure>> {
        let state = self.shared.status.lock().expect("Recording audio status");
        let (id, status, observed) = (*state)?;
        if id != self.next.get() {
            return None;
        }
        Some(match status {
            Status::Ready(state) if observed.elapsed() <= Duration::from_millis(250) => Ok(state),
            Status::Ready(_) => Ok(State::default()),
            Status::Failed(error) => Err(error),
        })
    }

    pub fn state(&self) -> Result<State, Failure> {
        self.status().unwrap_or(Ok(State::default()))
    }

    pub fn generation(&self) -> u64 {
        self.next.get()
    }

    pub fn render(&self, generation: u64, start: Instant, frames: usize, output: &mut Vec<u8>) {
        self.shared
            .packets
            .render(generation, start, frames, output);
    }

    pub fn pause(&self) {
        self.shared
            .segment
            .lock()
            .expect("Recording audio segment")
            .take();
        self.thread.unpark();
    }
}

impl Drop for Driver {
    fn drop(&mut self) {
        self.shared.quit.store(true, Ordering::Release);
        self.pause();
    }
}

fn run(shared: &Shared, options: Options) {
    // SAFETY: The worker is dedicated to audio and initializes its own COM apartment.
    let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() };
    let clock = initialized.then(Reference::open).flatten();
    let mut endpoints = Endpoints::default();
    let mut last = None;
    while !shared.quit.load(Ordering::Acquire) && shared.capture_life.load(Ordering::Acquire) {
        if let Some(segment) = shared.current().filter(|&segment| Some(segment) != last)
            && shared.live(segment)
        {
            if let Some(clock) = &clock {
                capture_segment(
                    shared,
                    segment,
                    options,
                    &mut endpoints,
                    clock,
                    last.is_none(),
                );
            } else {
                shared.status(segment, Status::Failed(Failure::AudioUnavailable));
            }
            last = Some(segment);
        } else {
            thread::park_timeout(BLOCK);
        }
    }
    if initialized {
        // SAFETY: The MTA was initialized here and all audio interfaces have already dropped.
        unsafe { CoUninitialize() };
    }
}

fn capture_segment(
    shared: &Shared,
    segment: Segment,
    options: Options,
    endpoints: &mut Endpoints,
    clock: &Reference,
    strict: bool,
) {
    let allowed = || shared.live(segment);
    let mut audio = match Audio::start(options, endpoints, &allowed, strict) {
        Ok(Some(audio)) => audio,
        Ok(None) => return,
        Err(error) => return shared.status(segment, Status::Failed(error)),
    };
    shared.status(segment, Status::Ready(audio.state()));
    while allowed() {
        match audio.collect(clock, &allowed, |source, packet| {
            if allowed() {
                shared.packets.push(segment.id, source, packet);
            }
        }) {
            Ok(state) => shared.status(segment, Status::Ready(state)),
            Err(error) => return shared.status(segment, Status::Failed(error)),
        }
        thread::park_timeout(BLOCK);
    }
}
