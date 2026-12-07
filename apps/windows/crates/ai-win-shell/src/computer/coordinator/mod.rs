mod actions;
mod context;
mod dispatch;
mod journal;
mod native;
pub(super) mod policy;
mod progress;
mod select;
mod service;
mod visual_delivery;
use super::{
    apps, browser,
    driver::Driver,
    engines::ComputerHandles,
    monitor::Live,
    sharing::{Sharing, desktop, picker},
};
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use ai_win_driver_kit::computer::{
    admission::Envelope,
    validation::{Reply, error, now_rfc3339},
};
use ai_win_relay::control_inbox::{ComputerEvent, ComputerRequest};
use journal::Journal;
use native::{Admission, Targets};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use windows::Win32::{Foundation::HWND, System::Com::*};

pub(super) enum Work {
    Event(ComputerEvent, usize, u64),
    Acknowledge(Value, super::RendererCall),
}
pub(super) struct Worker {
    targets: Targets,
    browsers: BTreeMap<String, context::BrowserSource>,
    sharing: Sharing,
    visual_watch: Option<super::sharing::Watch>,
    journal: Journal,
    devices: DeviceArbiter,
    handles: ComputerHandles,
    board: Live,
    serial: Arc<AtomicU64>,
    closed: Arc<AtomicBool>,
    wake: Arc<dyn Fn() + Send + Sync>,
    seen: u64,
    epoch: String,
    revoked: HashSet<String>,
    browser_deadlines: BTreeMap<String, Instant>,
    next_preview: Instant,
}

pub(super) struct Config {
    pub recover: Box<dyn Fn() -> Result<(), String> + Send>,
    pub dir: Option<PathBuf>,
    pub board: Live,
    pub devices: DeviceArbiter,
    pub handles: ComputerHandles,
    pub serial: Arc<AtomicU64>,
    pub closed: Arc<AtomicBool>,
    pub wake: Arc<dyn Fn() + Send + Sync>,
    pub picker: mpsc::SyncSender<picker::Selection>,
}
impl Config {
    fn acquire(&self, dir: &std::path::Path, rx: &mpsc::Receiver<Work>) -> Option<Journal> {
        while !self.closed.load(Ordering::Acquire) {
            let err = match Journal::open(dir).and_then(|journal| {
                (self.recover)().map_err(std::io::Error::other)?;
                Ok(journal)
            }) {
                Ok(j) => return Some(j),
                Err(e) => e,
            };
            if let Ok(mut b) = self.board.lock() {
                b.locked = err.kind() == std::io::ErrorKind::WouldBlock;
            }
            (self.wake)();
            let retry = Instant::now() + Duration::from_secs(2);
            while Instant::now() < retry && !self.closed.load(Ordering::Acquire) {
                match rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(Work::Event(ComputerEvent::Request(r), _, _)) => {
                        r.complete(Err(error(
                            "hostUnavailable",
                            "The computer host is not available.",
                        )));
                    }
                    Ok(Work::Acknowledge(_, r)) => {
                        r.complete(Err("The computer host is unavailable.".into()))
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => return None,
                    _ => {}
                }
            }
        }
        None
    }
    pub fn work(self, rx: mpsc::Receiver<Work>) {
        // SAFETY: a dedicated worker owns COM for its entire lifetime, including native selectors.
        if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_err() {
            return;
        }
        if let Some(journal) = self.dir.as_deref().and_then(|dir| self.acquire(dir, &rx)) {
            let seen = self.serial.load(Ordering::Acquire);
            let mut w = Worker {
                sharing: Sharing::new(self.devices.clone(), self.picker, self.wake.clone()),
                visual_watch: None,
                journal,
                devices: self.devices,
                handles: self.handles,
                board: self.board,
                serial: self.serial,
                closed: self.closed,
                wake: self.wake,
                seen,
                epoch: String::new(),
                targets: Default::default(),
                browsers: Default::default(),
                revoked: Default::default(),
                browser_deadlines: Default::default(),
                next_preview: Instant::now(),
            };
            w.probe();
            let mut probe = Instant::now();
            while !w.closed.load(Ordering::Acquire) {
                w.maintenance();
                match rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(Work::Event(event, owner, serial)) => {
                        w.event(event, HWND(owner as *mut _), serial)
                    }
                    Ok(Work::Acknowledge(ids, reply)) if reply.is_active() => {
                        reply.complete(w.journal.acknowledge(&ids).map(|()| json!({})).map_err(
                            |e| {
                                e["message"]
                                    .as_str()
                                    .unwrap_or("Acknowledgement failed")
                                    .to_owned()
                            },
                        ));
                        w.publish();
                    }
                    Ok(Work::Acknowledge(..)) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
                if probe.elapsed() > Duration::from_secs(30)
                    && w.targets.is_empty()
                    && w.sharing.run.is_empty()
                {
                    w.probe();
                    probe = Instant::now();
                }
            }
            w.clear();
            w.publish();
        }
        // SAFETY: successful CoInitializeEx above, all worker-owned COM objects have dropped.
        unsafe { CoUninitialize() }
    }
}
impl Worker {
    fn probe(&mut self) {
        let ready = Driver::start(self.journal.generation, None, &|| {
            self.closed.load(Ordering::Acquire)
        })
        .is_ok_and(|d| d.available("accessibility") && d.available("windowServerQueries"));
        if let Ok(mut b) = self.board.lock() {
            b.locked = false;
            b.native_ready = ready;
            b.host = self.journal.host.clone();
            b.generation = self.journal.generation;
        }
        self.publish()
    }
    fn clear(&mut self) {
        self.targets.clear();
        self.browsers.clear();
        self.sharing.clear();
        self.visual_watch.take();
        if let Some(browser) = &self.handles.browser {
            browser.disconnect();
        }
        self.handles.chrome.disconnect_all();
    }
    fn publish(&self) {
        let mut sources = self.sharing.previews();
        sources.extend(self.targets.values().map(|t| t.preview()));
        sources.extend(self.browsers.values().map(|b| b.preview.clone()));
        sources.truncate(4);
        if let Ok(mut b) = self.board.lock() {
            if self.serial.load(Ordering::Acquire) == self.seen {
                b.publish_sources(sources);
            }
            b.open_actions = self
                .journal
                .unsettled()
                .into_iter()
                .map(str::to_owned)
                .collect();
        }
        (self.wake)();
    }
    fn maintenance(&mut self) {
        let serial = self.serial.load(Ordering::Acquire);
        if serial != self.seen {
            self.revoked
                .extend(self.targets.values().map(|t| t.run.clone()));
            self.revoked.extend(
                self.browsers
                    .values()
                    .filter_map(|t| t.preview["runId"].as_str().map(str::to_owned)),
            );
            if !self.sharing.run.is_empty() {
                self.revoked.insert(self.sharing.run.clone());
            }
            self.revoked.extend(self.browser_deadlines.keys().cloned());
            self.browser_deadlines.clear();
            self.clear();
            self.seen = serial;
            self.publish();
        }
        self.targets.retain(|_, t| t.live());
        let expired = self
            .browser_deadlines
            .iter()
            .filter(|(_, end)| Instant::now() >= **end)
            .map(|(run, _)| run.clone())
            .collect::<Vec<_>>();
        for run in expired {
            self.browser_deadlines.remove(&run);
            self.revoked.insert(run.clone());
            if let Some(browser) = &self.handles.browser {
                browser.cancel(&run);
            }
            self.handles.chrome.cancel(&run, None);
            self.browsers.retain(|_, b| b.preview["runId"] != run);
        }
        self.sharing.maintain();
        if self.targets.is_empty() && self.browsers.is_empty() {
            self.visual_watch.take();
        }
        if self.next_preview <= Instant::now() {
            self.next_preview = Instant::now() + Duration::from_millis(500);
            let read = self.sharing.read_scope(true);
            let mut frames = self.sharing.monitor();
            let ids = self
                .targets
                .iter()
                .filter(|(_, t)| t.observed)
                .take(4 - frames.len().min(4))
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>();
            let mut scopes =
                self.visual_sources(&ids.iter().map(String::as_str).collect::<Vec<_>>(), None);
            for (id, t) in self
                .targets
                .iter_mut()
                .filter(|(_, t)| t.observed)
                .take(4 - frames.len().min(4))
            {
                let until = (Instant::now() + Duration::from_secs(2)).min(t.expires);
                let prior = scopes.get(id);
                let stop = || {
                    prior.is_none_or(|guard| !guard())
                        || Instant::now() >= until
                        || self.closed.load(Ordering::Acquire)
                        || self.serial.load(Ordering::Acquire) != serial
                };
                frames.push(context::window_frame(t, id, &read, &self.handles, &stop));
                if let Some(guard) = scopes.get_mut(id) {
                    *guard = read.guard(guard.clone());
                }
            }
            for (id, b) in &mut self.browsers {
                let current =
                    b.last_frame.as_ref().is_some_and(|(at, _, valid)| {
                        at.elapsed() < Duration::from_secs(2) && valid()
                    }) && Instant::now() < b.expires
                        && desktop::interactive()
                        && b.preview["taskId"]
                            .as_str()
                            .zip(b.preview["runId"].as_str())
                            .is_some_and(|(task, run)| {
                                self.handles.chrome.preview_current(task, run, &b.reference)
                            });
                if !current {
                    b.last_frame = None;
                }
                if let Some((_, frame, valid)) = &b.last_frame
                    && frames.len() < 4
                {
                    frames.push(frame.clone());
                    scopes.insert(id.clone(), valid.clone());
                }
            }
            self.publish();
            self.sharing.validate_delivery(&mut frames);
            let guards = self.frame_proofs(&frames, &scopes);
            if let Ok(mut b) = self.board.lock()
                && self.serial.load(Ordering::Acquire) == serial
            {
                b.publish_frames(frames, serial);
                for (source, guard) in guards {
                    b.guard_sources(|id| id == source, guard);
                }
            }
            (self.wake)();
        }
    }
}
