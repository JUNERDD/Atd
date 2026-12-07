use super::{
    low_level_hook::{self, INPUT, Observed, TAP},
    power::{Monitor, RESET},
    registrar::{Registrar, Registration},
    release_wait::{Ready, Wait},
};
use ai_win_core::hotkeys::{Chord, POLL_MS, ReleaseStep};
use serde_json::Value;
use std::{
    cell::RefCell,
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc::{self, Receiver, SyncSender},
    },
    thread::{self, JoinHandle},
    time::Duration,
};
use windows::Win32::{
    Foundation::{LPARAM, WPARAM},
    System::Threading::GetCurrentThreadId,
    UI::WindowsAndMessaging::*,
};

const CONTROL: u32 = WM_APP + 2;
const ACK_TIMEOUT: Duration = Duration::from_millis(400);

pub(super) enum Command {
    Replace(Vec<Registration>),
    Pause(bool),
}

thread_local! {
    static WATCH: RefCell<Weak<Live>> = const { RefCell::new(Weak::new()) };
}

/// The writer holds this guard only while an approved write can still be cancelled. The hook
/// publishes one counter and keeps no key codes, mouse coordinates or input history for it.
pub(super) fn input_watch() -> Option<impl Fn() -> bool + Send + Sync + 'static> {
    let live = WATCH.with_borrow(Weak::upgrade)?;
    if !live.available.load(Ordering::Acquire) {
        return None;
    }
    live.observers.fetch_add(1, Ordering::AcqRel);
    let guard = Watch {
        epoch: live.epoch.load(Ordering::Acquire),
        live,
    };
    Some(move || guard.current())
}

struct Watch {
    live: Arc<Live>,
    epoch: u64,
}

impl Watch {
    fn current(&self) -> bool {
        self.live.available.load(Ordering::Acquire)
            && self.live.epoch.load(Ordering::Acquire) == self.epoch
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.live.observers.fetch_sub(1, Ordering::AcqRel);
    }
}

struct Request(Command, SyncSender<Option<Value>>);

#[derive(Default)]
struct Live {
    epoch: Arc<AtomicU64>,
    observers: Arc<AtomicUsize>,
    available: AtomicBool,
    changed: AtomicBool,
    stopped: AtomicBool,
}

pub(super) struct Worker {
    thread: u32,
    handle: Option<JoinHandle<()>>,
    live: Arc<Live>,
    requests: SyncSender<Request>,
    ready: Receiver<Ready>,
}

impl Worker {
    pub fn start(wake: Arc<dyn Fn() + Send + Sync>) -> Option<Self> {
        let live = Arc::new(Live::default());
        let state = live.clone();
        let (start_tx, start_rx) = mpsc::sync_channel(1);
        let (requests, control) = mpsc::sync_channel(1);
        let (output, ready) = mpsc::sync_channel(1);
        let handle = thread::Builder::new()
            .name("atd-shortcuts".into())
            .spawn(move || {
                // SAFETY: PeekMessage initializes the worker thread's queue before IDs are shared.
                let thread = unsafe {
                    let _ = PeekMessageW(&mut MSG::default(), None, 0, 0, PM_NOREMOVE);
                    GetCurrentThreadId()
                };
                run(thread, &state, &wake, &start_tx, control, output);
                state.available.store(false, Ordering::Release);
                state.epoch.fetch_add(1, Ordering::AcqRel);
                state.changed.store(true, Ordering::Release);
                wake();
            })
            .ok()?;
        let thread = start_rx.recv_timeout(Duration::from_secs(2)).ok()?;
        WATCH.with_borrow_mut(|owner| *owner = Arc::downgrade(&live));
        Some(Self {
            thread,
            handle: Some(handle),
            live,
            requests,
            ready,
        })
    }

    pub fn send(&self, command: Command) -> Result<Option<Value>, String> {
        let (response, answer) = mpsc::sync_channel(1);
        self.requests
            .try_send(Request(command, response))
            .map_err(|_| "Shortcut listener is busy.")?;
        self.post(CONTROL)?;
        answer
            .recv_timeout(ACK_TIMEOUT)
            .map_err(|_| "Shortcut listener did not respond.".into())
    }

    pub fn available(&self) -> bool {
        self.live.available.load(Ordering::Acquire)
    }

    pub fn changed(&self) -> bool {
        self.live.changed.swap(false, Ordering::AcqRel)
    }

    pub fn take_ready(&self) -> Option<Ready> {
        self.ready.try_recv().ok()
    }

    pub fn current(&self, ready: &Ready) -> bool {
        self.available() && ready.current(&self.live.epoch)
    }

    pub fn watch(&self, ready: &Ready) -> impl Fn() -> bool + Send + Sync + use<> {
        let live = self.live.clone();
        let ready = ready.clone();
        move || live.available.load(Ordering::Acquire) && ready.current(&live.epoch)
    }

    fn post(&self, message: u32) -> Result<(), String> {
        if self.handle.as_ref().is_none_or(JoinHandle::is_finished) {
            return Err("Shortcut listener has closed.".into());
        }
        // SAFETY: The live worker created its queue before sending its ID and messages carry no pointers.
        unsafe { PostThreadMessageW(self.thread, message, WPARAM(0), LPARAM(0)) }
            .map_err(|err| err.to_string())
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.live.available.store(false, Ordering::Release);
        self.live.epoch.fetch_add(1, Ordering::AcqRel);
        self.live.stopped.store(true, Ordering::Release);
        let _ = self.post(WM_QUIT);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

fn run(
    thread: u32,
    live: &Arc<Live>,
    wake: &Arc<dyn Fn() + Send + Sync>,
    started: &SyncSender<u32>,
    control: Receiver<Request>,
    output: SyncSender<Ready>,
) {
    let Some(_monitor) = Monitor::open() else {
        return;
    };
    let mut hooks = low_level_hook::install(thread, live.epoch.clone(), live.observers.clone());
    live.available.store(hooks.is_some(), Ordering::Release);
    if started.send(thread).is_err() {
        return;
    }
    let mut registrar = Registrar::default();
    registrar.pause(hooks.is_none());
    let mut recording = false;
    let mut suspended = false;
    let mut pending = None;
    let mut timer = Timer::default();
    loop {
        let mut msg = MSG::default();
        // SAFETY: The message destination is valid, and this loop owns the queue and all hooks.
        if unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 <= 0 {
            break;
        }
        if live.stopped.load(Ordering::Acquire) {
            break;
        }
        match msg.message {
            CONTROL if msg.hwnd.is_invalid() => {
                let Ok(Request(command, response)) = control.try_recv() else {
                    continue;
                };
                let reply = match command {
                    Command::Replace(list) => {
                        if hooks.is_none() && !suspended {
                            hooks = low_level_hook::install(
                                thread,
                                live.epoch.clone(),
                                live.observers.clone(),
                            );
                            registrar.pause(hooks.is_none() || recording);
                            live.available.store(hooks.is_some(), Ordering::Release);
                        }
                        Some(registrar.replace(list))
                    }
                    Command::Pause(pause) => {
                        // A ready action can already be queued for the STA. Every pause
                        // boundary revokes that result, even with no currently held chord.
                        live.epoch.fetch_add(1, Ordering::AcqRel);
                        recording = pause;
                        registrar.pause(hooks.is_none() || recording);
                        pending = None;
                        None
                    }
                };
                if response.try_send(reply).is_err() {
                    // The STA stopped accepting this generation. No hotkey may outlive its owner.
                    break;
                }
            }
            RESET if msg.hwnd.is_invalid() => {
                pending = None;
                registrar.pause(true);
                hooks.take();
                suspended = msg.wParam.0 as u32 == PBT_APMSUSPEND;
                if !suspended {
                    hooks =
                        low_level_hook::install(thread, live.epoch.clone(), live.observers.clone());
                    registrar.pause(recording || hooks.is_none());
                }
                live.available.store(hooks.is_some(), Ordering::Release);
                live.changed.store(true, Ordering::Release);
                wake();
            }
            WM_HOTKEY | TAP if msg.hwnd.is_invalid() && hooks.is_some() && !recording => {
                if let Some(observed) = observation(&msg) {
                    pending = Wait::start(observed);
                }
            }
            WM_TIMER if msg.hwnd.is_invalid() && timer.0 != msg.wParam.0 => continue,
            _ => {
                // SAFETY: The OS window message is forwarded on this thread to its own window.
                unsafe { DispatchMessageW(&msg) };
            }
        }
        if let Some(mut wait) = pending.take() {
            match wait.poll(&live.epoch) {
                ReleaseStep::Waiting if timer.start() => pending = Some(wait),
                ReleaseStep::Ready => {
                    if let Some(id) = registrar.name(wait.id())
                        && output.try_send(wait.ready(id.to_owned())).is_ok()
                    {
                        wake();
                    }
                }
                _ => {}
            }
        }
        if pending.is_none() {
            timer.stop();
            INPUT.with_borrow_mut(|input| {
                if let Some(input) = input {
                    input.release = None;
                }
            });
        }
    }
}

fn observation(msg: &MSG) -> Option<Observed> {
    INPUT.with_borrow_mut(|state| {
        let input = state.as_mut()?;
        if msg.message == TAP {
            return input.completed_tap.take();
        }
        let id = u16::try_from(msg.wParam.0).ok()?;
        let lparam = u32::try_from(msg.lParam.0).ok()?;
        let chord = Chord {
            modifiers: (lparam & 15) as u8,
            vk: u8::try_from(lparam >> 16).ok()?,
        };
        let matches = input
            .pressed
            .is_some_and(|press| press.id == id && press.chord == Some(chord));
        matches.then(|| input.pressed.take()).flatten()
    })
}

#[derive(Default)]
struct Timer(usize);

impl Timer {
    fn start(&mut self) -> bool {
        if self.0 == 0 {
            // SAFETY: This worker owns the thread timer; it invokes no callback.
            self.0 = unsafe { SetTimer(None, 0, POLL_MS, None) };
        }
        self.0 != 0
    }
    fn stop(&mut self) {
        if self.0 != 0 {
            // SAFETY: This worker owns the identifier obtained from SetTimer.
            let _ = unsafe { KillTimer(None, std::mem::take(&mut self.0)) };
        }
    }
}

impl Drop for Timer {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod tests;
