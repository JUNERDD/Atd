mod sampler;

#[cfg(windows)]
use self::sampler::{Status, accepts_review, run_loop};
#[cfg(windows)]
use super::{
    display_freeze::Freeze, interactive, long_screenshot::auto_scroll::Auto, texture::Pixels,
};
#[cfg(windows)]
use crate::{
    app::module_windows::{
        ModuleWindows,
        overlays::{Button, Card, Overlay, Position},
    },
    win32::apartment::WinrtMta,
};
#[cfg(windows)]
use ai_win_core::{
    capabilities::{arbiter::DeviceArbiter, surfaces::DocumentToken},
    localization::Locale,
};
#[cfg(windows)]
use std::{
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender, TryRecvError},
    },
    thread,
    time::{Duration, Instant},
};
#[cfg(windows)]
use windows::Graphics::Capture::GraphicsCaptureItem;

#[cfg(windows)]
pub(super) struct Scroll {
    source: Option<GraphicsCaptureItem>,
    crop: Option<super::picker::Area>,
    overlay: Rc<Overlay>,
    worker: Option<Sampler>,
    status: Status,
    auto: Option<Auto>,
    automatic: bool,
    devices: DeviceArbiter,
    next_step: Instant,
    feedback: String,
    locale: Locale,
    painted: Instant,
}

#[cfg(windows)]
impl Scroll {
    pub fn open(
        windows: &ModuleWindows,
        token: DocumentToken,
        source: GraphicsCaptureItem,
        devices: DeviceArbiter,
        crop: Option<super::picker::Area>,
    ) -> Result<Self, String> {
        let overlay = windows.overlay(token, Position::Top)?;
        let view = Self {
            auto: None,
            automatic: false,
            devices,
            next_step: Instant::now(),
            feedback: String::new(),
            source: Some(source),
            crop,
            overlay,
            worker: None,
            status: Status::Starting,
            locale: windows.locale(),
            painted: Instant::now(),
        };
        view.show()?;
        Ok(view)
    }
    fn show(&self) -> Result<(), String> {
        let label = |key| self.locale.text(key).unwrap_or_default();
        let status = match self.status {
            Status::Starting => label("windows.capture.scroll.preparing"),
            Status::Scrolling => label("windows.capture.scroll.scrolling"),
            Status::Changed => label("windows.capture.scroll.noOverlap"),
            Status::Full => label("windows.capture.scroll.limitReached"),
        };
        let action = match (&self.auto, self.automatic) {
            (Some(auto), false) => {
                label("windows.capture.scroll.allowAuto").replace("%@", auto.label())
            }
            (_, true) => label("windows.capture.scroll.stopAuto").into(),
            _ => label("windows.capture.scroll.autoEllipsis").into(),
        };
        let title = if self.feedback.is_empty() {
            status
        } else {
            &self.feedback
        };
        self.overlay.present(
            Card {
                identity: "scroll".into(),
                title: title.into(),
                body: String::new(),
                compact: true,
                working: false,
                buttons: vec![
                    Button {
                        label: label("common.cancel").into(),
                        primary: false,
                        dismiss: true,
                    },
                    Button {
                        label: label("windows.capture.scroll.review").into(),
                        primary: true,
                        dismiss: false,
                    },
                    Button {
                        label: action,
                        primary: false,
                        dismiss: false,
                    },
                ],
            },
            640,
            48,
        )
    }

    fn manual(&mut self) {
        self.feedback = self
            .locale
            .text("windows.capture.scroll.manual")
            .unwrap_or_default()
            .into();
    }
    pub fn poll(&mut self) -> Result<Outcome, String> {
        if !self.overlay.available() {
            return Ok(Outcome::Cancel);
        }
        if !self.overlay.ready() {
            if self.painted.elapsed() >= Duration::from_secs(3) {
                return Ok(Outcome::Cancel);
            }
            return Ok(Outcome::Waiting);
        }
        let action = self.overlay.take_action();
        if action == Some(0) || !interactive() {
            return Ok(Outcome::Cancel);
        }
        if action == Some(2) {
            self.feedback.clear();
            if self.automatic {
                self.auto.take();
                self.automatic = false;
            } else if let Some(auto) = self.auto.as_mut() {
                match auto.start(&self.devices) {
                    Ok(()) => {
                        self.automatic = true;
                        self.next_step = Instant::now() + Duration::from_millis(600);
                    }
                    Err(_) => {
                        self.auto.take();
                        self.manual();
                    }
                }
            } else {
                self.auto = Auto::offer().ok();
                if self.auto.is_none() {
                    self.manual();
                }
            }
            self.show()?;
            self.painted = Instant::now();
            return Ok(Outcome::Waiting);
        }
        if let Some(item) = self.source.take() {
            self.worker = Some(Sampler::start(item, self.crop)?);
        }
        let (done, latest_status) = {
            let worker = self.worker.as_ref().ok_or("Capture worker unavailable.")?;
            (worker.done.try_recv(), worker.events.try_iter().last())
        };
        match done {
            Ok(result) => return result.map(Outcome::Image),
            Err(TryRecvError::Disconnected) => return Err("Scrolling capture stopped.".into()),
            Err(TryRecvError::Empty) => {}
        }
        let mut status_changed = false;
        if let Some(status) = latest_status
            && status != self.status
        {
            self.status = status;
            status_changed = true;
        }
        let review = accepts_review(self.status, action);
        if review {
            self.auto.take();
            self.automatic = false;
            if let Some(worker) = self.worker.as_ref() {
                worker.finish.store(true, Ordering::Release);
            }
        } else if self.automatic && Instant::now() >= self.next_step {
            if self.auto.as_mut().is_none_or(|auto| auto.step().is_err()) {
                self.auto.take();
                self.automatic = false;
                self.manual();
                status_changed = true;
            }
            self.next_step = Instant::now() + Duration::from_millis(500);
        }
        if status_changed && !review {
            self.show()?;
            self.painted = Instant::now();
        }
        Ok(Outcome::Waiting)
    }
}

#[cfg(windows)]
pub(super) enum Outcome {
    Waiting,
    Cancel,
    Image(Pixels),
}

#[cfg(windows)]
struct Sampler {
    live: Arc<AtomicBool>,
    finish: Arc<AtomicBool>,
    events: Receiver<Status>,
    done: Receiver<Result<Pixels, String>>,
}

#[cfg(windows)]
impl Sampler {
    fn start(item: GraphicsCaptureItem, crop: Option<super::picker::Area>) -> Result<Self, String> {
        let (send, done) = mpsc::sync_channel(1);
        let (state, events) = mpsc::sync_channel(3);
        let live = Arc::new(AtomicBool::new(true));
        let finish = Arc::new(AtomicBool::new(false));
        let active = live.clone();
        let save = finish.clone();
        thread::Builder::new()
            .name("atd-scrolling-capture".into())
            .spawn(move || {
                let result = WinrtMta::enter()
                    .map_err(|e| e.to_string())
                    .and_then(|_apartment| run(item, crop, &active, &save, &state));
                let _ = send.send(result);
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            live,
            finish,
            done,
            events,
        })
    }
}
#[cfg(windows)]
impl Drop for Sampler {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}

#[cfg(windows)]
fn run(
    item: GraphicsCaptureItem,
    crop: Option<super::picker::Area>,
    active: &AtomicBool,
    finish: &AtomicBool,
    events: &SyncSender<Status>,
) -> Result<Pixels, String> {
    if !active.load(Ordering::Acquire) || !interactive() {
        return Err("Capture cancelled.".into());
    }
    // A new scrolling session keeps the system border on the same previously picked item.
    let frames = Freeze::start(item, None).map_err(|e| e.to_string())?;
    let began = Instant::now();
    run_loop(
        active,
        finish,
        events,
        interactive,
        || began.elapsed(),
        || match frames.frame().map_err(|e| e.to_string())? {
            Some(frame) => match crop {
                Some(area) => area.crop(frame).map(Some),
                None => Ok(Some(frame)),
            },
            None => Ok(None),
        },
        thread::sleep,
    )
}
