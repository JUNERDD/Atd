use super::long_screenshot::auto_scroll::Auto;
use super::{
    display_freeze::Freeze,
    interactive,
    long_screenshot::{Progress, Stitch},
    texture::Pixels,
};
use crate::app::module_windows::{
    ModuleWindows,
    overlays::{Button, Card, Overlay, Position},
};
use ai_win_core::{
    capabilities::{arbiter::DeviceArbiter, surfaces::DocumentToken},
    localization::Locale,
};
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
use windows::{
    Graphics::Capture::GraphicsCaptureItem,
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
};

#[derive(Clone, Copy, Eq, PartialEq)]
enum Status {
    Starting,
    Scrolling,
    Changed,
    Full,
}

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
    zh: bool,
    painted: Instant,
}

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
            zh: windows.locale() == Locale::SimplifiedChinese,
            painted: Instant::now(),
        };
        view.show()?;
        Ok(view)
    }
    fn show(&self) -> Result<(), String> {
        let label = |en, cn| if self.zh { cn } else { en };
        let status = match self.status {
            Status::Starting => label("Preparing capture…", "正在准备…"),
            Status::Scrolling => label("Scroll the chosen source slowly", "请缓慢滚动已选来源"),
            Status::Changed => label(
                "No overlap. Scroll back to reconnect.",
                "画面没有重叠。请向回滚动以继续。",
            ),
            Status::Full => label("Image limit reached", "已达到图像大小上限"),
        };
        let action = match (&self.auto, self.automatic) {
            (Some(auto), false) => {
                if self.zh {
                    format!("允许滚动 {}", auto.label())
                } else {
                    format!("Allow scrolling {}", auto.label())
                }
            }
            (_, true) => label("Stop scrolling", "停止自动滚动").into(),
            _ => label("Auto-scroll…", "自动滚动…").into(),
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
                buttons: vec![
                    Button {
                        label: label("Cancel", "取消").into(),
                        primary: false,
                        dismiss: true,
                    },
                    Button {
                        label: label("Review", "预览").into(),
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
        self.feedback = if self.zh {
            "请手动滚动已选来源。"
        } else {
            "Scroll the chosen source manually."
        }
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
        if action == Some(1) {
            self.auto.take();
            self.automatic = false;
        }
        if self.automatic && Instant::now() >= self.next_step {
            if self.auto.as_mut().is_none_or(|auto| auto.step().is_err()) {
                self.auto.take();
                self.automatic = false;
                self.manual();
                self.show()?;
                self.painted = Instant::now();
            }
            self.next_step = Instant::now() + Duration::from_millis(500);
        }
        if let Some(item) = self.source.take() {
            self.worker = Some(Sampler::start(item, self.crop)?);
        }
        let worker = self.worker.as_ref().ok_or("Capture worker unavailable.")?;
        if action == Some(1) {
            worker.finish.store(true, Ordering::Release);
        }
        match worker.done.try_recv() {
            Ok(result) => return result.map(Outcome::Image),
            Err(TryRecvError::Disconnected) => return Err("Scrolling capture stopped.".into()),
            _ => {}
        }
        if let Some(status) = worker.events.try_iter().last()
            && status != self.status
        {
            self.status = status;
            self.show()?;
            self.painted = Instant::now();
        }
        Ok(Outcome::Waiting)
    }
}

pub(super) enum Outcome {
    Waiting,
    Cancel,
    Image(Pixels),
}

struct Sampler {
    live: Arc<AtomicBool>,
    finish: Arc<AtomicBool>,
    events: Receiver<Status>,
    done: Receiver<Result<Pixels, String>>,
}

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
                // SAFETY: This one worker owns the free-threaded WGC pool and balances WinRT.
                let result = unsafe { RoInitialize(RO_INIT_MULTITHREADED) }
                    .map_err(|e| e.to_string())
                    .and_then(|()| {
                        let result = run(item, crop, &active, &save, &state);
                        // SAFETY: All native capture objects from run have been released.
                        unsafe { RoUninitialize() };
                        result
                    });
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
impl Drop for Sampler {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}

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
    let mut image: Option<Stitch> = None;
    let began = Instant::now();
    let mut full = false;
    let mut last = Status::Starting;
    while active.load(Ordering::Acquire)
        && interactive()
        && began.elapsed() < Duration::from_secs(600)
    {
        if finish.load(Ordering::Acquire) {
            break;
        }
        if image.is_none() && began.elapsed() > Duration::from_secs(4) {
            return Err("The source did not provide a frame.".into());
        }
        if !full && let Some(frame) = frames.frame().map_err(|e| e.to_string())? {
            let frame = match crop {
                Some(area) => area.crop(frame)?,
                None => frame,
            };
            let status = if let Some(stitch) = &mut image {
                match stitch.push_cancellable(frame, || !active.load(Ordering::Acquire))? {
                    Progress::Still | Progress::Grew => Status::Scrolling,
                    Progress::Unmatched => Status::Changed,
                    Progress::Limit => {
                        full = true;
                        Status::Full
                    }
                }
            } else {
                image = Some(Stitch::new_cancellable(frame, || {
                    !active.load(Ordering::Acquire)
                })?);
                Status::Scrolling
            };
            if status != last && events.try_send(status).is_ok() {
                last = status;
            }
        }
        thread::sleep(Duration::from_millis(180));
    }
    if !finish.load(Ordering::Acquire) || !active.load(Ordering::Acquire) || !interactive() {
        return Err("Scrolling capture cancelled.".into());
    }
    image
        .map(Stitch::finish)
        .ok_or_else(|| "No scrolling frame is ready.".into())
}
