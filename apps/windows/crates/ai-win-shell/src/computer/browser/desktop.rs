use windows::{
    Win32::{
        Foundation::{HWND, LPARAM},
        Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute},
        UI::{
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, GetLastInputInfo, LASTINPUTINFO, VK_ESCAPE,
            },
            WindowsAndMessaging::*,
        },
    },
    core::BOOL,
};

pub(super) use super::super::sharing::desktop::interactive as unlocked;

pub(super) fn escape() -> bool {
    // SAFETY: This query samples only the Escape key and retains no state across calls.
    unsafe { GetAsyncKeyState(i32::from(VK_ESCAPE.0)) < 0 }
}

pub(super) fn last_input() -> Option<u32> {
    let mut data = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: GetLastInputInfo writes to a fully initialized, correctly sized LASTINPUTINFO.
    unsafe { GetLastInputInfo(&mut data).as_bool().then_some(data.dwTime) }
}

pub(super) fn frontmost_process() -> Option<u32> {
    let mut pid = 0;
    // SAFETY: The resulting window is queried only for its owner id and never reused.
    let thread = unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid)) };
    (thread != 0 && pid != 0).then_some(pid)
}

pub(super) fn visible_browser_window(pid: u32, allow_minimized: bool) -> Option<HWND> {
    struct WindowSearch {
        pid: u32,
        minimized: bool,
        found: Option<HWND>,
    }

    unsafe extern "system" fn examine(window: HWND, arg: LPARAM) -> BOOL {
        // SAFETY: EnumWindows invokes this on the current thread while the search is live.
        let search = unsafe { &mut *(arg.0 as *mut WindowSearch) };
        let mut owner = 0;
        let mut cloaked = 0u32;
        // SAFETY: EnumWindows provides the HWND. Both output fields are writable.
        let browser = unsafe {
            GetWindowThreadProcessId(window, Some(&mut owner)) != 0
                && owner == search.pid
                && IsWindowVisible(window).as_bool()
                && (search.minimized || !IsIconic(window).as_bool())
                && GetWindow(window, GW_OWNER).is_err()
                && DwmGetWindowAttribute(
                    window,
                    DWMWA_CLOAKED,
                    (&raw mut cloaked).cast(),
                    size_of_val(&cloaked) as u32,
                )
                .is_ok()
                && cloaked == 0
        };
        if browser {
            search.found = Some(window);
        }
        BOOL::from(!browser)
    }

    let mut search = WindowSearch {
        pid,
        minimized: allow_minimized,
        found: None,
    };
    // SAFETY: EnumWindows dispatches synchronously and never stores this stack pointer.
    let _ = unsafe { EnumWindows(Some(examine), LPARAM((&raw mut search) as isize)) };
    search.found
}

pub(super) fn show_browser(pid: u32) -> bool {
    let Some(window) = visible_browser_window(pid, true) else {
        return false;
    };
    // SAFETY: This is the identified managed process's HWND. This helper runs only from the
    // user's explicit Open Profile action, after an owned native confirmation.
    unsafe {
        let _ = ShowWindowAsync(window, SW_RESTORE);
        SetForegroundWindow(window).as_bool()
    }
}
