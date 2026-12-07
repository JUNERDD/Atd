use super::{
    super::hotkeys::keyboard_handoff::on_input_desktop,
    endpoint_permit::DriverTicket,
    wasapi_audio::{Audio, CHANNELS, Endpoints, Failure, Options, RATE, State},
};
use ai_win_core::capabilities::arbiter::Lease;
use std::{
    cell::Cell,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    thread::{self, Thread},
    time::{Duration, Instant},
};
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};

const BLOCK: Duration = Duration::from_millis(10);
const AUDIO_START: Duration = Duration::from_secs(2);
pub(super) const BLOCK_FRAMES: usize = RATE as usize / 100;
const PACKET_BYTES: usize = BLOCK_FRAMES * CHANNELS as usize * 2;

#[derive(Debug, Clone, Copy)]
enum Status {
    Ready(State),
    Failed(Failure),
}

struct Shared {
    segment: AtomicU64,
    quit: AtomicBool,
    capture_life: Arc<AtomicBool>,
    status: Mutex<Option<(u64, Status, Instant)>>,
}

impl Shared {
    fn live(&self, segment: u64) -> bool {
        segment != 0
            && self.segment.load(Ordering::Acquire) == segment
            && !self.quit.load(Ordering::Acquire)
            && self.capture_life.load(Ordering::Acquire)
            && on_input_desktop()
    }

    fn status(&self, segment: u64, status: Status) {
        if self.live(segment) {
            *self.status.lock().expect("Recording audio status") =
                Some((segment, status, Instant::now()));
        }
    }
}

pub(super) struct Driver {
    shared: Arc<Shared>,
    thread: Thread,
    packets: Receiver<(u64, Vec<u8>)>,
    next: Cell<u64>,
}

impl Driver {
    pub fn open(
        options: Options,
        microphone: Option<Lease>,
        capture_life: Arc<AtomicBool>,
    ) -> std::io::Result<Option<Self>> {
        if !options.any() {
            return Ok(None);
        }
        let ticket = DriverTicket::acquire().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::WouldBlock, "Audio drivers are occupied")
        })?;
        let shared = Arc::new(Shared {
            segment: AtomicU64::new(0),
            quit: AtomicBool::new(false),
            capture_life,
            status: Mutex::new(None),
        });
        let (send, packets) = sync_channel(20);
        let driver = shared.clone();
        let worker = thread::Builder::new()
            .name("atd-audio-driver".into())
            .spawn(move || {
                let _ticket = ticket;
                let _microphone = microphone;
                run(&driver, options, &send);
            })?;
        Ok(Some(Self {
            shared,
            thread: worker.thread().clone(),
            packets,
            next: Cell::new(0),
        }))
    }

    pub fn begin(&self, allowed: &impl Fn() -> bool) -> Result<Option<State>, Failure> {
        let id = self
            .next
            .get()
            .checked_add(1)
            .expect("Recording audio generation");
        self.next.set(id);
        self.shared.segment.store(id, Ordering::Release);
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

    pub fn mix(&self, output: &mut Vec<u8>) {
        while let Ok((generation, pcm)) = self.packets.try_recv() {
            if generation == self.next.get() {
                *output = pcm;
                return;
            }
        }
        output.clear();
        output.resize(PACKET_BYTES, 0);
    }

    pub fn pause(&self) {
        self.shared.segment.store(0, Ordering::Release);
        self.thread.unpark();
    }
}

impl Drop for Driver {
    fn drop(&mut self) {
        self.shared.quit.store(true, Ordering::Release);
        self.pause();
    }
}

fn run(shared: &Shared, options: Options, output: &SyncSender<(u64, Vec<u8>)>) {
    // SAFETY: The worker is dedicated to audio and initializes its own COM apartment.
    let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() };
    let mut endpoints = Endpoints::default();
    let mut last = 0;
    while !shared.quit.load(Ordering::Acquire) && shared.capture_life.load(Ordering::Acquire) {
        let segment = shared.segment.load(Ordering::Acquire);
        if segment != last && shared.live(segment) {
            if initialized {
                capture_segment(shared, segment, options, &mut endpoints, output, last == 0);
            } else {
                shared.status(segment, Status::Failed(Failure::AudioUnavailable));
            }
            last = segment;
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
    segment: u64,
    options: Options,
    endpoints: &mut Endpoints,
    output: &SyncSender<(u64, Vec<u8>)>,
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
        match audio.collect(&allowed) {
            Ok(state) => shared.status(segment, Status::Ready(state)),
            Err(error) => return shared.status(segment, Status::Failed(error)),
        }
        if allowed() {
            let mut packet = Vec::with_capacity(PACKET_BYTES);
            audio.mix(BLOCK_FRAMES, &mut packet);
            let _ = output.try_send((segment, packet));
        }
        thread::park_timeout(BLOCK);
    }
}
