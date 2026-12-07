mod style;
pub(super) mod style_read;

use super::Failure;
pub(super) use crate::capabilities::surfaces::hotkeys::keyboard_handoff::on_input_desktop as desktop_ready;
use std::{ffi::c_void, mem::size_of};
pub(super) use style::window_style;
use windows::Win32::{
    Foundation::{CloseHandle, FILETIME, HANDLE, HWND},
    Security::{
        GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_MANDATORY_LABEL,
        TOKEN_QUERY, TokenIntegrityLevel,
    },
    System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, GetProcessTimes, OpenProcess, OpenProcessToken,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    },
    UI::{
        Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
        WindowsAndMessaging::{
            ES_PASSWORD, GA_ROOT, GUITHREADINFO, GetAncestor, GetClassNameW, GetForegroundWindow,
            GetGUIThreadInfo, GetWindowDisplayAffinity, GetWindowThreadProcessId,
            SetForegroundWindow, WDA_NONE,
        },
    },
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Identity {
    hwnd: usize,
    focus: usize,
    pub process: u32,
    thread: u32,
    process_created: u64,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Target {
    pub identity: Identity,
    last_input: u32,
}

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
        let mut wide = [0u16; 1024];
        let mut len = wide.len() as u32;
        // SAFETY: The live process handle and writable UTF-16 buffer match the Win32 query.
        unsafe {
            QueryFullProcessImageNameW(
                handle.0,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(wide.as_mut_ptr()),
                &mut len,
            )
        }
        .ok()?;
        let path = String::from_utf16(wide.get(..len as usize)?).ok()?;
        let name = std::path::Path::new(&path).file_stem()?.to_str()?;
        if name.is_empty()
            || name.len() > 255
            || name.chars().any(|ch| {
                ch.is_control() || matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
        {
            return None;
        }
        Some(name.to_owned())
    }

    fn same_process(self) -> bool {
        window_ids(hwnd(self.hwnd)) == Some((self.thread, self.process))
            && process_evidence(self.process).is_ok_and(|created| created == self.process_created)
    }
}

pub(super) fn foreground() -> usize {
    // SAFETY: Win32 returns an opaque HWND with no borrowed memory.
    unsafe { GetForegroundWindow() }.0 as usize
}

fn hwnd(value: usize) -> HWND {
    HWND(value as *mut c_void)
}

fn identify(expected: usize) -> Result<Identity, Failure> {
    if expected == 0 || foreground() != expected {
        return Err(Failure::TargetChanged);
    }
    inspect_identity(expected)
}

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
    // SAFETY: These are read-only queries about the GUI thread's focused HWND.
    unsafe {
        if GetAncestor(focus, GA_ROOT) != hwnd(expected) {
            return Err(Failure::TargetChanged);
        }
        let mut class = [0u16; 16];
        if GetClassNameW(focus, &mut class) == 4
            && class[..4] == [b'E' as u16, b'd' as u16, b'i' as u16, b't' as u16]
            && window_style(focus)? & ES_PASSWORD != 0
        {
            return Err(Failure::Protected);
        }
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

fn display_protection(window: HWND) -> Result<(), Failure> {
    let mut affinity = u32::MAX;
    // SAFETY: Query only. The output is meaningful only when the call succeeds.
    unsafe { GetWindowDisplayAffinity(window, &mut affinity) }
        .map_err(|_| Failure::DisplayProtectionUnavailable)?;
    super::clipboard_version::allow_affinity(Some(affinity), WDA_NONE.0)
        .then_some(())
        .ok_or(Failure::Protected)
}

#[cfg(test)]
mod affinity_tests;

fn window_ids(window: HWND) -> Option<(u32, u32)> {
    let mut process = 0;
    // SAFETY: The synchronous call writes to this local PID slot, if the HWND still exists.
    let thread = unsafe { GetWindowThreadProcessId(window, Some(&mut process)) };
    (thread != 0 && process != 0).then_some((thread, process))
}

fn process_evidence(pid: u32) -> Result<u64, Failure> {
    // SAFETY: Query-only process rights, without handle inheritance.
    let process = Owned(
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
            .map_err(|_| Failure::Protected)?,
    );
    let mut created = FILETIME::default();
    // SAFETY: Pseudo handle belongs to this process. Both opened tokens are query-only.
    let own = unsafe { GetCurrentProcess() };
    if integrity(process.0)
        .zip(integrity(own))
        .is_none_or(|(target, own)| target > own)
    {
        return Err(Failure::Protected);
    }
    // SAFETY: The owned process handle and four writable time buffers live through the call.
    unsafe {
        GetProcessTimes(
            process.0,
            &mut created,
            &mut FILETIME::default(),
            &mut FILETIME::default(),
            &mut FILETIME::default(),
        )
    }
    .map_err(|_| Failure::TargetChanged)?;
    Ok(u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime))
}

fn integrity(process: HANDLE) -> Option<u32> {
    let mut token = HANDLE::default();
    // SAFETY: Query-only access to a live process token and a writable handle output.
    unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) }.ok()?;
    let token = Owned(token);
    // TOKEN_MANDATORY_LABEL and its bounded SID fit in this aligned buffer.
    let mut buffer = [0usize; 32];
    let mut used = 0;
    // SAFETY: On success Windows initializes the label and its SID inside the aligned buffer.
    unsafe {
        GetTokenInformation(
            token.0,
            TokenIntegrityLevel,
            Some(buffer.as_mut_ptr().cast()),
            size_of::<[usize; 32]>() as u32,
            &mut used,
        )
        .ok()?;
        if used < size_of::<TOKEN_MANDATORY_LABEL>() as u32 {
            return None;
        }
        let sid = (*buffer.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        if sid.is_invalid() {
            return None;
        }
        let count = *GetSidSubAuthorityCount(sid);
        (count > 0).then(|| *GetSidSubAuthority(sid, u32::from(count - 1)))
    }
}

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

struct Owned(HANDLE);

impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: This guard owns an opened process or token handle, never a pseudo handle.
        let _ = unsafe { CloseHandle(self.0) };
    }
}
