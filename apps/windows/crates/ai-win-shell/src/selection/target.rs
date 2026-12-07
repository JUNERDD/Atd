#[cfg(windows)]
mod style;
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) mod style_read;

use super::Failure;
#[cfg(windows)]
pub(super) use {
    crate::hotkeys::keyboard_handoff::on_input_desktop as desktop_ready, style::window_style,
};
#[cfg(windows)]
use {
    crate::win32::target_guard::{
        DisplayProtection, display_affinity_allowed, is_password_control, process_allowed_handle,
    },
    ai_win_core::capabilities::identifiers::has_unsafe_display_chars,
    ai_win_platform::identity::{creation_time, process_image_path},
    std::{ffi::c_void, mem::size_of},
    windows::Win32::{
        Foundation::{CloseHandle, HANDLE, HWND},
        System::Threading::{GetCurrentProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        UI::{
            Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
            WindowsAndMessaging::{
                GA_ROOT, GUITHREADINFO, GetAncestor, GetForegroundWindow, GetGUIThreadInfo,
                GetWindowThreadProcessId, SetForegroundWindow,
            },
        },
    },
};

#[cfg(windows)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Identity {
    hwnd: usize,
    focus: usize,
    pub process: u32,
    thread: u32,
    process_created: u64,
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug)]
pub(super) struct Target {
    pub identity: Identity,
    last_input: u32,
}

#[cfg(windows)]
impl Target {
    pub(super) fn capture(expected: usize) -> Result<Self, Failure> {
        if !desktop_ready() {
            return Err(Failure::Protected);
        }
        let last_input = last_input().ok_or(Failure::TargetChanged)?;
        let identity = identify(expected)?;
        identity.check_foreground()?;
        if identity.process_created == 0 {
            return Err(Failure::TargetChanged);
        }
        Ok(Self {
            identity,
            last_input,
        })
    }

    pub(super) fn current(self) -> Result<(), Failure> {
        self.verify(true)
    }

    pub(super) fn verify(self, track_input: bool) -> Result<(), Failure> {
        if !desktop_ready() {
            return Err(Failure::Protected);
        }
        if track_input && last_input() != Some(self.last_input) {
            return Err(Failure::TargetChanged);
        }
        self.identity.check_foreground()
    }
}

#[cfg(windows)]
impl Identity {
    pub(super) fn window_handle(self) -> usize {
        self.hwnd
    }

    pub(super) fn focus_handle(self) -> usize {
        self.focus
    }

    /// Refresh metadata only for the last proven external field while the authorized panel
    /// owns the foreground. The original window, process lifetime and child still must match.
    pub(super) fn verify_behind_panel(self, panel: HWND) -> Result<(), Failure> {
        if !desktop_ready() {
            return Err(Failure::Protected);
        }
        if foreground() != panel.0 as usize
            || inspect_identity(self.hwnd)? != self
            || foreground() != panel.0 as usize
        {
            return Err(Failure::TargetChanged);
        }
        Ok(())
    }

    pub(super) fn wps_window_handle(self) -> Option<u32> {
        // USER handles use the low 32 bits under Win32 interop. Permit only that value and its
        // ordinary sign-extended representation on the two supported 64-bit architectures.
        let low = self.hwnd as u32;
        (low != 0 && (self.hwnd == low as usize || self.hwnd == low as i32 as isize as usize))
            .then_some(low)
    }

    pub(super) fn owns_clipboard(self, owner: HWND) -> bool {
        if owner.is_invalid() || !self.same_process() {
            return false;
        }
        // SAFETY: GetAncestor and window_ids only inspect the observed clipboard HWND. The
        // process must still have the original creation time and own the exact foreground root.
        (unsafe { GetAncestor(owner, GA_ROOT) }) == hwnd(self.hwnd)
            && window_ids(owner).is_some_and(|(_, pid)| pid == self.process)
    }

    pub(super) fn is_foreground(self) -> bool {
        self.check_foreground().is_ok()
    }

    fn check_foreground(self) -> Result<(), Failure> {
        (identify(self.hwnd)? == self)
            .then_some(())
            .ok_or(Failure::TargetChanged)
    }

    /// Following a successful prompt, foreground restoration is limited to the exact saved
    /// window. The final capture still checks its process lifetime, focus child and integrity.
    pub(super) fn restore(self, owner: HWND) -> Result<Target, Failure> {
        if !desktop_ready() {
            return Err(Failure::Protected);
        }
        let foreground = foreground();
        if foreground != self.hwnd {
            if foreground != owner.0 as usize || !self.same_process() {
                return Err(Failure::TargetChanged);
            }
            // SAFETY: The user just approved restoration from this owned foreground dialog.
            // Ordinary Windows focus policy applies and the re-read below verifies its outcome.
            if !unsafe { SetForegroundWindow(hwnd(self.hwnd)) }.as_bool() {
                return Err(Failure::TargetChanged);
            }
        }
        let target = Target::capture(self.hwnd)?;
        (target.identity == self)
            .then_some(target)
            .ok_or(Failure::TargetChanged)
    }

    pub(super) fn app_name(self) -> Option<String> {
        if !self.same_process() {
            return None;
        }
        // SAFETY: A query-only process handle never inherits into another process.
        let handle = Owned(
            unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, self.process) }.ok()?,
        );
        let path = process_image_path(handle.0).ok()?;
        let name = path.file_stem()?.to_str()?;
        if name.is_empty() || name.len() > 255 || has_unsafe_display_chars(name) {
            return None;
        }
        Some(name.to_owned())
    }

    fn same_process(self) -> bool {
        window_ids(hwnd(self.hwnd)) == Some((self.thread, self.process))
            && process_evidence(self.process).is_ok_and(|created| created == self.process_created)
    }
}

#[cfg(windows)]
pub(super) fn foreground() -> usize {
    // SAFETY: Win32 returns an opaque HWND with no borrowed memory.
    unsafe { GetForegroundWindow() }.0 as usize
}

#[cfg(windows)]
fn hwnd(value: usize) -> HWND {
    HWND(value as *mut c_void)
}

#[cfg(windows)]
fn identify(expected: usize) -> Result<Identity, Failure> {
    if expected == 0 || foreground() != expected {
        return Err(Failure::TargetChanged);
    }
    inspect_identity(expected)
}

#[cfg(windows)]
fn inspect_identity(expected: usize) -> Result<Identity, Failure> {
    let (thread, process) = window_ids(hwnd(expected)).ok_or(Failure::TargetChanged)?;
    display_protection(hwnd(expected))?;
    // SAFETY: GetCurrentProcessId reads this process's ID and has no arguments.
    if process == unsafe { GetCurrentProcessId() } {
        return Err(Failure::NoSelection);
    }
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: The output is an initialized, correctly sized Win32 structure.
    unsafe { GetGUIThreadInfo(thread, &mut info) }.map_err(|_| Failure::TargetChanged)?;
    let focus = info.hwndFocus;
    if focus.is_invalid()
        || info.hwndActive != hwnd(expected)
        || window_ids(focus).is_none_or(|(_, owner)| owner != process)
    {
        return Err(Failure::TargetChanged);
    }
    // SAFETY: GetAncestor is a read-only query about the GUI thread's focused HWND.
    if unsafe { GetAncestor(focus, GA_ROOT) } != hwnd(expected) {
        return Err(Failure::TargetChanged);
    }
    if is_password_control(focus) != Some(false) {
        return Err(Failure::Protected);
    }
    let process_created = process_evidence(process)?;
    Ok(Identity {
        hwnd: expected,
        focus: focus.0 as usize,
        thread,
        process,
        process_created,
    })
}

#[cfg(windows)]
fn display_protection(window: HWND) -> Result<(), Failure> {
    display_affinity_allowed(window).map_err(|error| match error {
        DisplayProtection::Unavailable => Failure::DisplayProtectionUnavailable,
        DisplayProtection::Protected => Failure::Protected,
    })
}

#[cfg(all(windows, test))]
mod affinity_tests;

#[cfg(windows)]
fn window_ids(window: HWND) -> Option<(u32, u32)> {
    let mut process = 0;
    // SAFETY: The synchronous call writes to this local PID slot, if the HWND still exists.
    let thread = unsafe { GetWindowThreadProcessId(window, Some(&mut process)) };
    (thread != 0 && process != 0).then_some((thread, process))
}

#[cfg(windows)]
fn process_evidence(pid: u32) -> Result<u64, Failure> {
    // SAFETY: Query-only process rights, without handle inheritance.
    let process = Owned(
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
            .map_err(|_| Failure::Protected)?,
    );
    if !process_allowed_handle(process.0) {
        return Err(Failure::Protected);
    }
    creation_time(process.0).map_err(|_| Failure::TargetChanged)
}

#[cfg(windows)]
fn last_input() -> Option<u32> {
    let mut info = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: Both LASTINPUTINFO fields are initialized and writable.
    unsafe { GetLastInputInfo(&mut info) }
        .as_bool()
        .then_some(info.dwTime)
}

#[cfg(windows)]
struct Owned(HANDLE);

#[cfg(windows)]
impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: This guard owns an opened process or token handle, never a pseudo handle.
        let _ = unsafe { CloseHandle(self.0) };
    }
}
