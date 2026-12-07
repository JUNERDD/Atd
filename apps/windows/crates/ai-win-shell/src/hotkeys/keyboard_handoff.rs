use std::{
    ffi::c_void,
    mem::{size_of, size_of_val},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows::Win32::{
    Foundation::{HANDLE, HWND},
    Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation},
    System::{
        RemoteDesktop::{
            WTS_CONNECTSTATE_CLASS, WTS_CURRENT_SESSION, WTSActive, WTSConnectState, WTSFreeMemory,
            WTSQuerySessionInformationW,
        },
        StationsAndDesktops::{
            CloseDesktop, DESKTOP_READOBJECTS, GetProcessWindowStation, GetThreadDesktop,
            GetUserObjectInformationW, OpenInputDesktop, UOI_NAME,
        },
        Threading::{
            GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId, OpenProcess,
            OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
    UI::WindowsAndMessaging::{
        ES_PASSWORD, GUITHREADINFO, GWL_STYLE, GetClassNameW, GetForegroundWindow,
        GetGUIThreadInfo, GetWindowLongPtrW, GetWindowThreadProcessId,
    },
};
use windows::core::PWSTR;

pub(in crate::capabilities::surfaces) const ATD_INPUT_TAG: usize = 0x4154_4449;

pub(super) fn foreground() -> usize {
    // SAFETY: No pointers cross the call; Windows returns an opaque window handle.
    unsafe { GetForegroundWindow() }.0 as usize
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Target {
    hwnd: usize,
    thread: u32,
    process: u32,
}

impl Target {
    pub fn capture(hwnd: usize) -> Option<Self> {
        if hwnd == 0 || foreground() != hwnd {
            return None;
        }
        let mut process = 0;
        // SAFETY: The handle is opaque and the synchronous output points to a writable u32.
        let thread =
            unsafe { GetWindowThreadProcessId(HWND(hwnd as *mut c_void), Some(&mut process)) };
        (thread != 0 && process != 0).then_some(Self {
            hwnd,
            thread,
            process,
        })
    }

    pub fn intact(self) -> bool {
        Self::capture(self.hwnd) == Some(self)
    }

    pub fn authorized(self) -> bool {
        on_input_desktop()
            && self.intact()
            && at_most_our_elevation(self.process) == Some(true)
            && password_field(self.thread) == Some(false)
    }
}

fn at_most_our_elevation(process: u32) -> Option<bool> {
    fn elevated(process: HANDLE) -> Option<bool> {
        let mut token = HANDLE::default();
        let mut info = TOKEN_ELEVATION::default();
        let mut size = 0;
        // SAFETY: The token output and TokenElevation buffer match the Win32 types.
        unsafe {
            OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
            let token = OwnedHandle::from_raw_handle(token.0);
            GetTokenInformation(
                HANDLE(token.as_raw_handle()),
                TokenElevation,
                Some((&mut info as *mut TOKEN_ELEVATION).cast()),
                size_of::<TOKEN_ELEVATION>() as u32,
                &mut size,
            )
            .ok()?;
        }
        Some(info.TokenIsElevated != 0)
    }

    // SAFETY: The current process uses a pseudo-handle. The foreign handle is query-only and owned.
    unsafe {
        if process == GetCurrentProcessId() {
            return Some(true);
        }
        let target = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).ok()?;
        let target = OwnedHandle::from_raw_handle(target.0);
        let elevated_target = elevated(HANDLE(target.as_raw_handle()))?;
        Some(!elevated_target || elevated(GetCurrentProcess())?)
    }
}

fn password_field(thread: u32) -> Option<bool> {
    let mut gui = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    let mut class = [0u16; 64];
    // SAFETY: The queries only read window metadata. No cross-process messages or text are read.
    unsafe {
        GetGUIThreadInfo(thread, &mut gui).ok()?;
        if gui.hwndFocus.is_invalid() {
            return Some(false);
        }
        let size = usize::try_from(GetClassNameW(gui.hwndFocus, &mut class)).ok()?;
        if size == 0 {
            return None;
        }
        let class = String::from_utf16_lossy(&class[..size]).to_ascii_lowercase();
        Some(
            (class == "edit" || class.starts_with("richedit"))
                && GetWindowLongPtrW(gui.hwndFocus, GWL_STYLE) & ES_PASSWORD as isize != 0,
        )
    }
}

/// Opening the input desktop for metadata is also a permission check. A locked workstation,
/// UAC secure desktop, or disconnected session cannot provide an interactive Default desktop.
pub(in crate::capabilities::surfaces) fn on_input_desktop() -> bool {
    fn name(handle: HANDLE) -> Option<String> {
        let mut buffer = [0u16; 256];
        // SAFETY: The object is live for this call and buffer points to writable memory.
        unsafe {
            GetUserObjectInformationW(
                handle,
                UOI_NAME,
                Some(buffer.as_mut_ptr().cast()),
                size_of_val(&buffer) as u32,
                None,
            )
        }
        .ok()?;
        let end = buffer.iter().position(|&unit| unit == 0)?;
        String::from_utf16(&buffer[..end]).ok()
    }

    if !connected() {
        return false;
    }
    // SAFETY: Opening only a read handle does not switch to, or interact with, a different desktop.
    // The input handle is closed below; station and thread desktop are borrowed handles.
    unsafe {
        let Some(station) = GetProcessWindowStation()
            .ok()
            .and_then(|station| name(HANDLE(station.0)))
        else {
            return false;
        };
        let Some(current) = GetThreadDesktop(GetCurrentThreadId())
            .ok()
            .and_then(|desktop| name(HANDLE(desktop.0)))
        else {
            return false;
        };
        if !station.eq_ignore_ascii_case("WinSta0") || !current.eq_ignore_ascii_case("Default") {
            return false;
        }
        let Ok(input) = OpenInputDesktop(Default::default(), false, DESKTOP_READOBJECTS) else {
            return false;
        };
        let active = name(HANDLE(input.0));
        let _ = CloseDesktop(input);
        active.is_some_and(|active| active.eq_ignore_ascii_case(&current))
    }
}

fn connected() -> bool {
    let mut buffer = PWSTR::null();
    let mut size = 0;
    // SAFETY: Query only this process's own session. WTS provides a buffer for the fixed
    // WTSConnectState type and it is freed below.
    unsafe {
        if WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSConnectState,
            &mut buffer,
            &mut size,
        )
        .is_err()
            || buffer.is_null()
        {
            return false;
        }
        let active = size as usize >= size_of::<WTS_CONNECTSTATE_CLASS>()
            && buffer.0.cast::<WTS_CONNECTSTATE_CLASS>().read_unaligned() == WTSActive;
        WTSFreeMemory(buffer.0.cast());
        active
    }
}
