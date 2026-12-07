mod authority;
mod evidence;
mod geometry;
mod recheck;
mod uia;

use crate::capabilities::surfaces::selection::{ForegroundIdentity, capture_foreground};
use geometry::Geometry;
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
    },
    thread,
    time::{Duration, Instant},
};
use windows::{
    Foundation::Metadata::ApiInformation,
    Graphics::Capture::{GraphicsCaptureAccess, GraphicsCaptureAccessKind, GraphicsCaptureItem},
    Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus,
    Win32::{
        Foundation::HWND,
        System::WinRT::{
            Graphics::Capture::IGraphicsCaptureItemInterop, RO_INIT_MULTITHREADED, RoInitialize,
            RoUninitialize,
        },
        UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW},
    },
    core::{HSTRING, factory},
};
use windows_future::AsyncStatus;

pub(in crate::capabilities::surfaces::capture) use evidence::{Bounds, Verification};

const CHANGED: &str = "The selected foreground window changed.";
const UNSUPPORTED: &str = "Windows cannot verify controls on this capture source.";
const DENIED: &str = "Windows did not grant programmatic window capture.";
const FRESHNESS: Duration = Duration::from_secs(1);
static COLLECTING: AtomicBool = AtomicBool::new(false);

pub(in crate::capabilities::surfaces::capture) struct Candidate {
    target: Target,
    label: String,
}

#[derive(Clone, Copy)]
struct Target {
    hwnd: usize,
    identity: ForegroundIdentity,
    geometry: Geometry,
}

impl Target {
    fn current(self) -> bool {
        // Check before and after reading geometry so a failed handle or a target changing during
        // DWM and Win32 observation never grants access to a new foreground window.
        self.identity.is_foreground()
            && Geometry::read(hwnd(self.hwnd)) == Some(self.geometry)
            && self.identity.is_foreground()
    }
}

type Reply = Receiver<Result<Source, String>>;

impl Candidate {
    /// Invoked only from the user-chosen control capture mode, before the confirmation card.
    pub fn offer() -> Result<Self, String> {
        if !programmatic_supported() {
            return Err(DENIED.into());
        }
        // SAFETY: Queries the current foreground window, never a name or path supplied by UI.
        let window = unsafe { GetForegroundWindow() };
        let identity = capture_foreground(window.0 as usize).ok_or(CHANGED)?;
        let geometry = Geometry::read(window).ok_or(UNSUPPORTED)?;
        let app = identity.app_name().ok_or(UNSUPPORTED)?;
        let mut title = [0u16; 256];
        // SAFETY: GetWindowTextW on a foreign top-level HWND only reads the system caption.
        let length = unsafe { GetWindowTextW(window, &mut title) };
        let label = label(
            &app,
            &String::from_utf16_lossy(&title[..length.max(0) as usize]),
        );
        let target = Target {
            hwnd: window.0 as usize,
            identity,
            geometry,
        };
        if !target.current() {
            return Err(CHANGED.into());
        }
        Ok(Self { target, label })
    }

    pub fn label(&self) -> &str {
        &self.label
    }

    /// Invoke only after the person confirms the displayed window on the owned overlay.
    pub fn start(self, live: Arc<AtomicBool>) -> Result<Reply, String> {
        if !active(self.target, &live) {
            return Err(CHANGED.into());
        }
        let reservation = Reservation::begin()?;
        let target = self.target;
        let (tx, rx) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("atd-capture-elements".into())
            .spawn(move || {
                let _reservation = reservation;
                let apartment = match Apartment::open() {
                    Ok(apartment) => apartment,
                    Err(error) => {
                        let _ = tx.send(Err(error));
                        return;
                    }
                };
                let _apartment = apartment;
                let (source, worker) = match prepare(target, live) {
                    Ok(result) => result,
                    Err(error) => {
                        let _ = tx.send(Err(error));
                        return;
                    }
                };
                if tx.send(Ok(source)).is_ok() {
                    worker.run();
                }
            })
            .map_err(|_| UNSUPPORTED)?;
        Ok(rx)
    }
}

pub(in crate::capabilities::surfaces::capture) struct Source {
    pub item: GraphicsCaptureItem,
    target: Target,
    live: Arc<AtomicBool>,
    verified: Arc<Mutex<Option<Instant>>>,
    commands: SyncSender<evidence::Request>,
    _closed: authority::ItemClosed,
}

impl Source {
    pub fn current(&self) -> bool {
        let current = self.window_current()
            && self
                .verified
                .lock()
                .is_ok_and(|seen| seen.is_some_and(|at| at.elapsed() <= FRESHNESS));
        if !current {
            self.live.store(false, Ordering::Release);
        }
        current
    }

    /// During the one post-frame query there is no UIA heartbeat yet. The frame remains hidden;
    /// the exact native foreground, geometry and asynchronous revocation signals must still hold.
    pub fn window_current(&self) -> bool {
        active(self.target, &self.live)
            && self.item.Size().is_ok_and(|size| {
                size.Width > 0
                    && size.Height > 0
                    && self
                        .target
                        .geometry
                        .matches_frame(size.Width as u32, size.Height as u32)
            })
    }

    pub fn recheck(&self, width: u32, height: u32) -> Result<Verification, String> {
        if !self.current() || !self.target.geometry.matches_frame(width, height) {
            return Err(CHANGED.into());
        }
        Verification::start(&self.commands)
    }
}

impl Drop for Source {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}

fn active(target: Target, live: &AtomicBool) -> bool {
    live.load(Ordering::Acquire) && target.current()
}

fn prepare(target: Target, live: Arc<AtomicBool>) -> Result<(Source, recheck::Watch), String> {
    let current = || active(target, &live);
    let automation = uia::Root::bind(target, &current)?;
    if !current() {
        return Err(CHANGED.into());
    }
    request_permission(&live)?;
    let access = authority::Access::watch(&live)?;
    let deadline = Instant::now() + Duration::from_secs(1);
    while !current() && live.load(Ordering::Acquire) && Instant::now() < deadline {
        // The system consent UI may have taken focus. No source is observed until the exact
        // authorized window is foreground again.
        thread::sleep(Duration::from_millis(20));
    }
    if !automation.current(&current) {
        return Err(CHANGED.into());
    }
    let interop =
        factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().map_err(|_| DENIED)?;
    // SAFETY: The HWND comes directly from the confirmed target. Programmatic Allowed and
    // identical foreground identity are verified on this worker before allocating the item.
    let item: GraphicsCaptureItem =
        unsafe { interop.CreateForWindow(hwnd(target.hwnd)) }.map_err(|_| DENIED)?;
    let closed = authority::ItemClosed::watch(&item, &live)?;
    let size = item.Size().map_err(|_| UNSUPPORTED)?;
    if size.Width <= 0
        || size.Height <= 0
        || !target
            .geometry
            .matches_frame(size.Width as u32, size.Height as u32)
    {
        return Err(UNSUPPORTED.into());
    }
    if !access.allowed() {
        return Err(DENIED.into());
    }
    let first = automation.regions(target, &current)?;
    if !access.allowed() || !automation.current(&current) {
        return Err(CHANGED.into());
    }
    let verified = Arc::new(Mutex::new(Some(Instant::now())));
    let (commands, receive) = mpsc::sync_channel(1);
    let worker = recheck::Watch {
        target,
        live: live.clone(),
        verified: Arc::downgrade(&verified),
        automation,
        access,
        first,
        commands: receive,
    };
    Ok((
        Source {
            item,
            target,
            live,
            verified,
            commands,
            _closed: closed,
        },
        worker,
    ))
}

fn request_permission(live: &AtomicBool) -> Result<(), String> {
    if !programmatic_supported() || !live.load(Ordering::Acquire) {
        return Err(DENIED.into());
    }
    let request =
        GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Programmatic)
            .map_err(|_| DENIED)?;
    let until = Instant::now() + Duration::from_secs(45);
    while live.load(Ordering::Acquire) && Instant::now() < until {
        match request.Status() {
            Ok(AsyncStatus::Started) => thread::sleep(Duration::from_millis(20)),
            Ok(AsyncStatus::Completed)
                if request.GetResults().ok() == Some(AppCapabilityAccessStatus::Allowed) =>
            {
                return Ok(());
            }
            _ => return Err(DENIED.into()),
        }
    }
    let _ = request.Cancel();
    Err(DENIED.into())
}

pub(super) fn programmatic_supported() -> bool {
    ApiInformation::IsTypePresent(&HSTRING::from(
        "Windows.Graphics.Capture.GraphicsCaptureAccess",
    ))
    .unwrap_or(false)
}

fn hwnd(value: usize) -> HWND {
    HWND(value as *mut _)
}

fn label(app: &str, caption: &str) -> String {
    let title: String = caption
        .chars()
        .filter(|ch| {
            !ch.is_control() && !matches!(*ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(120)
        .collect();
    if title.trim().is_empty() {
        app.into()
    } else {
        format!("{app} — {}", title.trim())
    }
}

struct Reservation;
impl Reservation {
    fn begin() -> Result<Self, String> {
        COLLECTING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self)
            .map_err(|_| UNSUPPORTED.into())
    }
}
impl Drop for Reservation {
    fn drop(&mut self) {
        COLLECTING.store(false, Ordering::Release);
    }
}

struct Apartment;
impl Apartment {
    fn open() -> Result<Self, String> {
        // SAFETY: Initializes WinRT and COM on the dedicated fresh MTA thread.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| UNSUPPORTED)?;
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: Matches this thread's successful RoInitialize.
        unsafe { RoUninitialize() };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirmation_names_the_process_and_strips_direction_overrides_from_the_caption() {
        assert_eq!(label("notepad", " private\u{202e}\r "), "notepad — private");
        assert_eq!(label("notepad", "\u{2067} "), "notepad");
    }
}
