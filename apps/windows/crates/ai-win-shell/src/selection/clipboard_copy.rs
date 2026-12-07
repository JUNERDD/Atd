// The source application's Ctrl+C owns its own clipboard publication. Require the system
// history/roaming preferences to be explicitly off, then read only the exact chosen source.
use super::{
    Failure,
    clipboard_data::{self as data, Clipboard, Entry, Privacy},
    clipboard_version::{can_copy, may_restore},
    paste_input::{release, send_control},
    target::Identity,
    worker::Request,
};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
use std::{
    thread,
    time::{Duration, Instant},
};
use windows::{
    ApplicationModel::DataTransfer::Clipboard as WinRtClipboard,
    Win32::{
        Foundation::HWND,
        UI::{Input::KeyboardAndMouse::VK_C, WindowsAndMessaging::*},
    },
    core::w,
};

const POLL: Duration = Duration::from_millis(10);
const READ_WAIT: Duration = Duration::from_millis(300);
const RESTORE_WAIT: Duration = Duration::from_millis(1000);

pub(super) fn read(
    devices: &DeviceArbiter,
    request: &Request,
    limit: usize,
    revalidate: impl FnOnce() -> Result<(), Failure>,
) -> Result<String, Failure> {
    let _lease = devices
        .claim(&[DeviceResource::Clipboard])
        .map_err(|_| Failure::Busy)?;
    if !privacy_off() || !release(|| request.live().is_ok(), VK_C) {
        return Err(Failure::Interrupted);
    }
    let window = MemoryWindow::open().ok_or(Failure::Unavailable)?;
    let privacy = Privacy::register().ok_or(Failure::Unavailable)?;
    let (original, before) = {
        let clipboard = Clipboard::open(window.0).ok_or(Failure::Busy)?;
        let before = data::sequence();
        let snapshot = clipboard
            .snapshot(&|| request.live().is_ok(), &privacy)
            .ok_or(Failure::Unavailable)?;
        if before == 0 || before != data::sequence() {
            return Err(Failure::Interrupted);
        }
        (snapshot, before)
    };
    revalidate()?;
    if data::sequence() != before || !privacy_off() {
        return Err(Failure::Interrupted);
    }
    request.arm_copy()?;
    let started = Instant::now();
    let sent = send_control(VK_C);
    let candidate = acquire(window.0, request, before, started)?;
    let Some((clipboard, observed)) = candidate else {
        return Err(Failure::NoSelection);
    };
    let read = if sent && started.elapsed() < READ_WAIT && request.live().is_ok() && privacy_off() {
        clipboard
            .copy_text(&privacy, limit)
            .ok_or(Failure::NoSelection)
    } else {
        Err(Failure::Interrupted)
    };
    let current = data::sequence();
    let result = restore(
        &clipboard,
        request.target.identity,
        observed,
        current,
        original,
    );
    result?;
    if !privacy_off() {
        return Err(Failure::Protected);
    }
    request.live()?;
    read
}

fn privacy_off() -> bool {
    can_copy(
        WinRtClipboard::IsHistoryEnabled().ok(),
        WinRtClipboard::IsRoamingEnabled().ok(),
    )
}

fn acquire(
    window: HWND,
    request: &Request,
    before: u32,
    started: Instant,
) -> Result<Option<(Clipboard, u32)>, Failure> {
    let source = request.target.identity;
    let mut observed = None;
    while started.elapsed() < RESTORE_WAIT {
        let candidate = data::sequence();
        if observed.is_none() && !request.copy_uninterrupted() {
            return Err(Failure::Interrupted);
        }
        if candidate == before {
            if observed.is_some() {
                return Err(Failure::Interrupted);
            }
            thread::sleep(POLL);
            continue;
        }
        if *observed.get_or_insert(candidate) != candidate
            || candidate == 0
            || !data::owner().is_some_and(|owner| source.owns_clipboard(owner))
        {
            return Err(Failure::Interrupted);
        }
        if let Some(clipboard) = Clipboard::open(window) {
            if !may_restore(
                candidate,
                data::sequence(),
                data::owner().is_some_and(|owner| source.owns_clipboard(owner)),
            ) {
                return Err(Failure::Interrupted);
            }
            return Ok(Some((clipboard, candidate)));
        }
        thread::sleep(POLL);
    }
    Ok(None)
}

fn restore(
    clipboard: &Clipboard,
    source: Identity,
    observed: u32,
    current: u32,
    original: Vec<Entry>,
) -> Result<(), Failure> {
    if !may_restore(
        observed,
        current,
        data::owner().is_some_and(|owner| source.owns_clipboard(owner)),
    ) {
        return Err(Failure::Interrupted);
    }
    // The backup is the user's original clipboard, including privacy records as supplied by
    // its source. Do not republish it if privacy changed during the requested copy.
    if !privacy_off() {
        return Err(Failure::Protected);
    }
    if !clipboard.clear() {
        return Err(Failure::Unavailable);
    }
    let mut complete = true;
    for entry in original {
        complete &= entry.set();
    }
    complete.then_some(()).ok_or(Failure::Unavailable)
}

struct MemoryWindow(HWND);

impl MemoryWindow {
    fn open() -> Option<Self> {
        // SAFETY: A built-in message-only control lives on the clipboard worker for this call.
        unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!(""),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                None,
                None,
            )
        }
        .ok()
        .map(Self)
    }
}

impl Drop for MemoryWindow {
    fn drop(&mut self) {
        // SAFETY: The worker owns this private window until the clipboard guard has closed.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}
