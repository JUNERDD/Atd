use super::native_input_blocked;
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code};
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{
        GA_ROOT, GUITHREADINFO, GetAncestor, GetForegroundWindow, GetGUIThreadInfo,
        GetWindowThreadProcessId,
    },
};

#[derive(PartialEq, Eq)]
pub(crate) struct NativeFocus {
    pub(super) root: HWND,
    pub(super) pid: u32,
    focused: HWND,
    thread: u32,
}

impl NativeFocus {
    pub(super) fn read() -> Result<Self, DriverFailure> {
        let mut gui = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        let mut pid = 0;
        // SAFETY: Read local native window state without a provider call or input injection.
        unsafe {
            let root = GetForegroundWindow();
            GetGUIThreadInfo(0, &mut gui).map_err(|_| denied())?;
            let thread = GetWindowThreadProcessId(root, Some(&mut pid));
            if thread == 0
                || gui.hwndActive != root
                || GetAncestor(gui.hwndFocus, GA_ROOT) != root
                || native_input_blocked(gui.hwndFocus)
            {
                return Err(denied());
            }
            Ok(Self {
                root,
                pid,
                focused: gui.hwndFocus,
                thread,
            })
        }
    }

    pub(super) fn require_current(&self) -> Result<(), DriverFailure> {
        if *self == Self::read()? {
            return Ok(());
        }
        Err(denied())
    }
}

fn denied() -> DriverFailure {
    DriverFailure::new(
        Code::SecureInput,
        "Could not verify the focused element and its ancestors",
    )
}
