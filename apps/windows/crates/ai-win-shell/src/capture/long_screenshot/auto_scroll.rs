//! A separately approved foreground window can scroll through one verified UI Automation
//! provider. The capture picker and its source remain under independent user/OS control.

mod uia;

use crate::capabilities::surfaces::{
    hotkeys::{self, keyboard_handoff::on_input_desktop},
    selection::{ForegroundIdentity, capture_foreground},
};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
    },
    thread,
};
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowDisplayAffinity, WDA_NONE},
};

const UNAVAILABLE: &str = "Auto-scroll is unavailable for this window. Scroll manually.";
const CHANGED: &str = "Auto-scroll stopped after input or a change to the approved window.";
const END: &str = "The approved window cannot scroll farther.";

pub(in crate::capabilities::surfaces::capture) struct Auto {
    target: Target,
    label: String,
    run: Option<Run>,
}

#[derive(Clone, Copy)]
struct Target {
    hwnd: usize,
    identity: ForegroundIdentity,
}

impl Target {
    fn current(self) -> bool {
        if !on_input_desktop() || !self.identity.is_foreground() {
            return false;
        }
        let mut affinity = u32::MAX;
        // SAFETY: The identity read verified this foreground HWND and PID immediately above.
        // Unknown affinity is not interpreted as permission to automate a protected window.
        unsafe { GetWindowDisplayAffinity(HWND(self.hwnd as *mut _), &mut affinity) }.is_ok()
            && affinity == WDA_NONE.0
    }
}

struct Run {
    cancelled: Arc<AtomicBool>,
    steps: SyncSender<()>,
    events: Receiver<Result<(), String>>,
    ready: bool,
    input: Arc<dyn Fn() -> bool + Send + Sync>,
}

impl Auto {
    /// Snapshot the foreground app after a person's click on the nonactivating capture UI.
    pub(in crate::capabilities::surfaces::capture) fn offer() -> Result<Self, String> {
        // SAFETY: This only reads which window currently owns foreground input.
        let hwnd = unsafe { GetForegroundWindow() }.0 as usize;
        let identity = capture_foreground(hwnd).ok_or(UNAVAILABLE)?;
        let target = Target { hwnd, identity };
        if !target.current() {
            return Err(UNAVAILABLE.into());
        }
        let name = identity.app_name().ok_or(UNAVAILABLE)?;
        Ok(Self {
            target,
            label: format!("{name} · 0x{hwnd:X}"),
            run: None,
        })
    }

    pub(in crate::capabilities::surfaces::capture) fn label(&self) -> &str {
        &self.label
    }

    /// Only the caller's explicit confirmation for this label may enter this method. The
    /// low-level hook has already seen the button release that produced that confirmation.
    pub(in crate::capabilities::surfaces::capture) fn start(
        &mut self,
        devices: &DeviceArbiter,
    ) -> Result<(), String> {
        if self.run.is_some() || !self.target.current() {
            return Err(CHANGED.into());
        }
        let lease = devices.claim(&[DeviceResource::ForegroundInput])?;
        let input: Arc<dyn Fn() -> bool + Send + Sync> =
            Arc::new(hotkeys::input_watch().ok_or(UNAVAILABLE)?);
        let worker_input = input.clone();
        let target = self.target;
        let cancelled = Arc::new(AtomicBool::new(false));
        let abort = cancelled.clone();
        let (steps, work) = mpsc::sync_channel(1);
        let (updates, events) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("windows-capture-scroll".into())
            .spawn(move || {
                // Keep the foreground lease while even one native transaction could still be in
                // flight. Dropping the UI sends cancellation before releasing that ownership.
                let _lease = lease;
                let current =
                    || !abort.load(Ordering::Acquire) && worker_input() && target.current();
                let result = uia::run(
                    target,
                    &current,
                    || work.recv().is_ok(),
                    || updates.send(Ok(())).is_ok(),
                );
                if let Err(error) = result {
                    let _ = updates.send(Err(error));
                }
            })
            .map_err(|error| error.to_string())?;
        self.run = Some(Run {
            cancelled,
            steps,
            events,
            ready: false,
            input,
        });
        Ok(())
    }

    /// Queue a single verified increment. An outstanding probe or increment consumes this tick.
    pub(in crate::capabilities::surfaces::capture) fn step(&mut self) -> Result<(), String> {
        if !self.target.current() {
            self.run.take();
            return Err(CHANGED.into());
        }
        let run = self.run.as_mut().ok_or(UNAVAILABLE)?;
        let result = run.step();
        if result.is_err() {
            self.run.take();
        }
        result
    }
}

impl Run {
    fn step(&mut self) -> Result<(), String> {
        if !(self.input)() {
            return Err(CHANGED.into());
        }
        match self.events.try_recv() {
            Ok(Ok(())) => self.ready = true,
            Ok(Err(error)) => return Err(error),
            Err(mpsc::TryRecvError::Disconnected) => return Err(CHANGED.into()),
            Err(mpsc::TryRecvError::Empty) => {}
        }
        if self.ready {
            self.steps.try_send(()).map_err(|_| CHANGED)?;
            self.ready = false;
        }
        Ok(())
    }
}

impl Drop for Run {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}
