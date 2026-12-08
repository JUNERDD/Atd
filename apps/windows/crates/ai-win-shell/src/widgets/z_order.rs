use std::cell::Cell;
use windows::Win32::{
    Foundation::{HWND, LPARAM},
    Graphics::Dwm::{DWMWA_EXCLUDED_FROM_PEEK, DwmSetWindowAttribute},
    System::Threading::GetCurrentProcessId,
    UI::{Accessibility::*, WindowsAndMessaging::*},
};
use windows::core::w;

pub const CLASS: windows::core::PCWSTR = w!("Atd.DesktopPin");
pub const REVEAL: u32 = WM_APP + 72;

thread_local! {
    static ACTIVATING: Cell<Option<usize>> = const { Cell::new(None) };
}

#[derive(Debug)]
pub struct ActivationPermit(Option<usize>);

pub fn allow_activation(hwnd: HWND) -> ActivationPermit {
    let key = (!hwnd.is_invalid()).then_some(hwnd.0 as usize);
    ActivationPermit(ACTIVATING.with(|slot| slot.replace(key)))
}

impl Drop for ActivationPermit {
    fn drop(&mut self) {
        let previous = self.0;
        ACTIVATING.with(|slot| slot.set(previous));
    }
}

pub fn protect(hwnd: HWND) {
    let enabled: i32 = 1;
    // SAFETY: Atd owns this top-level HWND. DWM reads a BOOL-sized value.
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_EXCLUDED_FROM_PEEK,
            (&raw const enabled).cast(),
            4,
        );
        let _ = SetWindowDisplayAffinity(hwnd, WDA_NONE);
    }
}

pub fn bottom(hwnd: HWND) {
    // SAFETY: The caller owns this non-topmost pin window on its STA.
    let _ = unsafe {
        SetWindowPos(
            hwnd,
            Some(HWND_BOTTOM),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
    };
}

pub unsafe fn constrain(lparam: LPARAM) {
    // SAFETY: Only called by WM_WINDOWPOSCHANGING. LPARAM names its live WINDOWPOS.
    if let Some(position) = unsafe { (lparam.0 as *mut WINDOWPOS).as_mut() } {
        if !position.flags.contains(SWP_NOZORDER) {
            position.hwndInsertAfter = HWND_BOTTOM;
        }
        let allowed = !position.hwnd.is_invalid()
            && ACTIVATING.with(|slot| slot.get()) == Some(position.hwnd.0 as usize);
        if !allowed {
            position.flags |= SWP_NOACTIVATE;
        }
    }
}

#[derive(Debug)]
pub struct MinimizeHook(HWINEVENTHOOK);
impl MinimizeHook {
    pub fn new() -> Option<Self> {
        // SAFETY: An out-of-context hook runs this static callback on the owning STA. It watches
        // only this process, and the callback also verifies the HWND class.
        let hook = unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_MINIMIZESTART,
                EVENT_SYSTEM_MINIMIZESTART,
                None,
                Some(minimized),
                GetCurrentProcessId(),
                0,
                WINEVENT_OUTOFCONTEXT,
            )
        };
        (!hook.is_invalid()).then_some(Self(hook))
    }
}
impl Drop for MinimizeHook {
    fn drop(&mut self) {
        // SAFETY: The hook is active and owned by its installing STA.
        let _ = unsafe { UnhookWinEvent(self.0) };
    }
}

unsafe extern "system" fn minimized(
    _: HWINEVENTHOOK,
    _: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _: u32,
    _: u32,
) {
    if object != OBJID_WINDOW.0 || child != 0 || hwnd.is_invalid() {
        return;
    }
    let mut class = [0u16; 64];
    // SAFETY: The class buffer covers the whole requested size. This callback owns no HWND.
    let length = unsafe { GetClassNameW(hwnd, &mut class) } as usize;
    if class[..length]
        .iter()
        .copied()
        .eq("Atd.DesktopPin".encode_utf16())
    {
        // SAFETY: The pin handles its own minimized state after the native transition.
        let _ = unsafe { PostMessageW(Some(hwnd), REVEAL, Default::default(), Default::default()) };
    }
}
