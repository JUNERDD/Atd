use windows::{
    Win32::{
        Foundation::HWND,
        System::RemoteDesktop::{
            NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification,
            WTSUnRegisterSessionNotification,
        },
        UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, WINDOW_EX_STYLE, WINDOW_STYLE},
    },
    core::w,
};

pub(super) fn unlocked() -> bool {
    ai_win_platform::target_guard::session_unlocked()
}

pub(crate) struct Notifications(HWND);

impl Notifications {
    pub(crate) fn new() -> windows::core::Result<Self> {
        // SAFETY: Create a private, invisible top-level window on the current hook message
        // thread. All class/name pointers are static, and the RAII wrapper owns the HWND.
        unsafe {
            let window = Self(CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!(""),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                None,
                None,
                None,
                None,
            )?);
            WTSRegisterSessionNotification(window.0, NOTIFY_FOR_THIS_SESSION)?;
            Ok(window)
        }
    }

    pub(crate) fn hwnd(&self) -> HWND {
        self.0
    }
}

impl Drop for Notifications {
    fn drop(&mut self) {
        // SAFETY: The window belongs to this thread. Both APIs accept the owned HWND.
        unsafe {
            let _ = WTSUnRegisterSessionNotification(self.0);
            let _ = DestroyWindow(self.0);
        }
    }
}
