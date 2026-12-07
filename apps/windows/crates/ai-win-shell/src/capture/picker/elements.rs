#[cfg(windows)]
mod access;
#[cfg(windows)]
mod authority;
#[cfg_attr(not(windows), allow(dead_code))]
mod evidence;
#[cfg(windows)]
mod geometry;
#[cfg(windows)]
mod recheck;
#[cfg(windows)]
mod uia;

#[cfg(windows)]
pub(super) use access::{Consent, Unavailable};
use ai_win_core::capabilities::identifiers::sanitize_display_text;
#[cfg(windows)]
pub(in crate::capture) use evidence::{Bounds, Verification};
#[cfg(windows)]
use {
    crate::{
        selection::{ForegroundIdentity, capture_foreground},
        win32::apartment::WinrtMta,
    },
    geometry::Geometry,
    std::{
        sync::{
            Arc, Mutex,
            atomic::{AtomicBool, Ordering},
            mpsc::{self, Receiver, SyncSender},
        },
        thread,
        time::{Duration, Instant},
    },
    windows::{
        Graphics::Capture::GraphicsCaptureItem,
        Win32::{
            Foundation::HWND,
            System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop,
            UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW},
        },
        core::factory,
    },
};

const CHANGED: &str = "The selected foreground window changed.";
const UNSUPPORTED: &str = "Windows cannot verify controls on this capture source.";
#[cfg(windows)]
const FRESHNESS: Duration = Duration::from_secs(1);

#[cfg(windows)]
pub(super) struct Candidate {
    target: Target,
    label: String,
    consent: Consent,
}

#[cfg(windows)]
#[derive(Clone, Copy)]
struct Target {
    hwnd: usize,
    identity: ForegroundIdentity,
    geometry: Geometry,
}

#[cfg(windows)]
impl Target {
    fn current(self) -> bool {
        // Check before and after reading geometry so a failed handle or a target changing during
        // DWM and Win32 observation never grants access to a new foreground window.
        self.identity.is_foreground()
            && Geometry::read(hwnd(self.hwnd)) == Some(self.geometry)
            && self.identity.is_foreground()
    }
}

#[cfg(windows)]
pub(super) type Reply = Receiver<Result<Source, Failure>>;

#[cfg(windows)]
pub(super) enum Failure {
    Access(Unavailable),
    Target(String),
}

#[cfg(windows)]
impl From<Unavailable> for Failure {
    fn from(reason: Unavailable) -> Self {
        Self::Access(reason)
    }
}

#[cfg(windows)]
impl From<String> for Failure {
    fn from(reason: String) -> Self {
        Self::Target(reason)
    }
}

#[cfg(windows)]
impl From<&str> for Failure {
    fn from(reason: &str) -> Self {
        Self::Target(reason.into())
    }
}

#[cfg(windows)]
pub(super) fn programmatic_access() -> Result<Consent, Unavailable> {
    access::exposure()
}

#[cfg(windows)]
impl Candidate {
    /// Invoked only from the user-chosen control capture mode, before the confirmation card.
    pub fn offer() -> Result<Self, Failure> {
        let consent = programmatic_access()?;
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
        Ok(Self {
            target,
            label,
            consent,
        })
    }

    pub fn label(&self) -> &str {
        &self.label
    }

    pub fn consent(&self) -> Consent {
        self.consent
    }

    /// Invoke only after the person confirms the displayed window on the owned overlay.
    pub fn start(self, live: Arc<AtomicBool>) -> Result<Reply, Failure> {
        if !active(self.target, &live) {
            return Err(CHANGED.into());
        }
        let reservation = authority::Reservation::begin()?;
        let target = self.target;
        let consent = self.consent;
        let (tx, rx) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("atd-capture-elements".into())
            .spawn(move || {
                let _reservation = reservation;
                let _apartment = match WinrtMta::enter() {
                    Ok(apartment) => apartment,
                    Err(_) => {
                        let _ = tx.send(Err(UNSUPPORTED.into()));
                        return;
                    }
                };
                let (source, worker) = match prepare(target, consent, live) {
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

#[cfg(windows)]
pub(in crate::capture) struct Source {
    pub item: GraphicsCaptureItem,
    target: Target,
    live: Arc<AtomicBool>,
    verified: Arc<Mutex<Option<Instant>>>,
    commands: SyncSender<evidence::Request>,
    _closed: authority::ItemClosed,
}

#[cfg(windows)]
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

#[cfg(windows)]
impl Drop for Source {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}

#[cfg(windows)]
fn active(target: Target, live: &AtomicBool) -> bool {
    live.load(Ordering::Acquire) && target.current()
}

#[cfg(windows)]
fn prepare(
    target: Target,
    consent: Consent,
    live: Arc<AtomicBool>,
) -> Result<(Source, recheck::Watch), Failure> {
    let current = || active(target, &live);
    let automation = uia::Root::bind(target, &current)?;
    if !current() {
        return Err(CHANGED.into());
    }
    let capability = access::authorize(consent, &live, &current)?;
    let access = authority::Access::watch(capability, &live)?;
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
        factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().map_err(|_| UNSUPPORTED)?;
    if !current() {
        return Err(CHANGED.into());
    }
    access.recheck()?;
    // SAFETY: The HWND comes directly from the confirmed target. Programmatic Allowed and
    // identical foreground identity are verified on this worker before allocating the item.
    let item: GraphicsCaptureItem =
        unsafe { interop.CreateForWindow(hwnd(target.hwnd)) }.map_err(|_| UNSUPPORTED)?;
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
    access.recheck()?;
    let first = automation.regions(target, &current)?;
    access.recheck()?;
    if !automation.current(&current) {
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

#[cfg(windows)]
fn hwnd(value: usize) -> HWND {
    HWND(value as *mut _)
}

fn label(app: &str, caption: &str) -> String {
    let title = sanitize_display_text(caption, 120);
    if title.trim().is_empty() {
        app.into()
    } else {
        format!("{app} — {}", title.trim())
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
