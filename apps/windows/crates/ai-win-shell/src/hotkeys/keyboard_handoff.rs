use crate::win32::target_guard;
use std::ffi::c_void;
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, LLMHF_INJECTED, LLMHF_LOWER_IL_INJECTED,
        MSLLHOOKSTRUCT,
    },
};

pub(crate) const ATD_INPUT_TAG: usize = 0x4154_4449;

pub(crate) fn is_physical_mouse_input(input: &MSLLHOOKSTRUCT) -> bool {
    input.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) == 0
        && input.dwExtraInfo != ATD_INPUT_TAG
}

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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum CapturedTarget {
    Window(Target),
    EmptyForeground,
}

impl CapturedTarget {
    pub fn capture(hwnd: usize, allow_empty: bool) -> Option<Self> {
        if hwnd == 0 {
            return (allow_empty && foreground() == 0).then_some(Self::EmptyForeground);
        }
        Target::capture(hwnd).map(Self::Window)
    }

    pub fn intact(self) -> bool {
        match self {
            Self::Window(target) => target.intact(),
            Self::EmptyForeground => foreground() == 0,
        }
    }

    pub fn authorized(self) -> bool {
        match self {
            Self::Window(target) => target.authorized(),
            Self::EmptyForeground => false,
        }
    }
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
            && target_guard::display_affinity_allowed_with_own_pid(
                HWND(self.hwnd as *mut c_void),
                true,
            )
            .is_ok()
            && target_guard::process_allowed_pid(self.process)
            && target_guard::thread_focus_is_password(self.thread) == Some(false)
    }
}

/// Returns `true` when `hwnd` is the live foreground window of a process outside Atd's token/IL
/// boundary (such as an elevated High-IL window), where Windows UIPI suppresses `WH_KEYBOARD_LL`
/// for a Medium-IL process even though kernel `RegisterHotKey` still delivers `WM_HOTKEY`.
pub(super) fn foreground_uipi_suppressed(hwnd: usize) -> bool {
    Target::capture(hwnd).is_some_and(|target| !target_guard::process_allowed_pid(target.process))
}

/// Opening the input desktop for metadata is also a permission check. A locked workstation,
/// UAC secure desktop, or disconnected session cannot provide an interactive Default desktop.
pub(crate) fn on_input_desktop() -> bool {
    target_guard::on_interactive_window_station_and_desktop()
}
