use windows::{
    Win32::{
        Foundation::HWND,
        System::RemoteDesktop::{
            NOTIFY_FOR_THIS_SESSION, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK, WTSActive,
            WTSFreeMemory, WTSINFOEXW, WTSQuerySessionInformationW, WTSRegisterSessionNotification,
            WTSSessionInfoEx, WTSUnRegisterSessionNotification,
        },
        UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, WINDOW_EX_STYLE, WINDOW_STYLE},
    },
    core::{PWSTR, w},
};

pub(super) fn unlocked() -> bool {
    // SAFETY: WTS returns a process-owned buffer. Read the documented level only after validating
    // its size and discriminator, then free the buffer exactly once.
    unsafe {
        let mut info = PWSTR::null();
        let mut bytes = 0;
        if WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut info,
            &mut bytes,
        )
        .is_err()
            || info.is_null()
        {
            return false;
        }
        let valid = if bytes as usize >= size_of::<WTSINFOEXW>() {
            let data = info.0.cast::<WTSINFOEXW>().read_unaligned();
            if data.Level == 1 {
                let session = data.Data.WTSInfoExLevel1;
                session.SessionState == WTSActive
                    && session.SessionFlags as u32 == WTS_SESSIONSTATE_UNLOCK
            } else {
                false
            }
        } else {
            false
        };
        WTSFreeMemory(info.0.cast());
        valid
    }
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
