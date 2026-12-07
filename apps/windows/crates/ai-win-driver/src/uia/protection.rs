use super::{Uia, require_unprotected};
use crate::guard::Operation;
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code};
use windows::Win32::UI::Accessibility::IUIAutomationElement;
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM},
        UI::WindowsAndMessaging::{
            ES_PASSWORD, EnumChildWindows, GWL_STYLE, GetClassNameW, GetWindowLongPtrW,
            IsWindowVisible,
        },
    },
    core::BOOL,
};

pub(super) fn native_password(hwnd: HWND) -> bool {
    if hwnd.is_invalid() {
        return false;
    }
    let mut class = [0; 64];
    // SAFETY: These queries only read fixed-size metadata of an HWND. No control content is
    // requested. The initialized array is writable for the whole call.
    unsafe {
        let length = GetClassNameW(hwnd, &mut class);
        if length <= 0 {
            return false;
        }
        let class = String::from_utf16_lossy(&class[..length as usize]).to_ascii_uppercase();
        (class == "EDIT" || class.starts_with("RICHEDIT"))
            && GetWindowLongPtrW(hwnd, GWL_STYLE) & ES_PASSWORD as isize != 0
    }
}

pub(super) fn visible_password(window: HWND) -> bool {
    unsafe extern "system" fn check(hwnd: HWND, state: LPARAM) -> BOOL {
        // SAFETY: The state is caller-owned and EnumChildWindows is synchronous.
        unsafe {
            if IsWindowVisible(hwnd).as_bool() && native_password(hwnd) {
                *(state.0 as *mut bool) = true;
                return false.into();
            }
        }
        true.into()
    }

    let mut found = native_password(window);
    if !found {
        // SAFETY: The callback's state pointer is valid until the enumeration returns. Only
        // the selected window's native descendants are inspected.
        unsafe {
            let _ = EnumChildWindows(Some(window), Some(check), LPARAM((&raw mut found) as isize));
        }
    }
    found
}

impl Uia {
    pub(super) fn require_target_ancestry(
        &self,
        operation: &Operation<'_>,
        element: &IUIAutomationElement,
        code: Code,
    ) -> Result<(), DriverFailure> {
        let invalid = || {
            DriverFailure::new(
                code,
                "The granted window does not own a verifiably unprotected input destination",
            )
        };
        // SAFETY: Compare live ancestry to the selected HWND. Inspect protection only, including
        // raw containers omitted by the control-view cache. No ancestor content is read.
        unsafe {
            let root = self
                .automation
                .ElementFromHandle(operation.target.hwnd)
                .map_err(|_| invalid())?;
            let condition = self.automation.RawViewCondition().map_err(|_| invalid())?;
            let walker = self
                .automation
                .CreateTreeWalker(&condition)
                .map_err(|_| invalid())?;
            let mut current = element.clone();
            for _ in 0..64 {
                if current.CurrentProcessId().ok() != Some(operation.target.wire.pid as i32) {
                    break;
                }
                require_unprotected(&current)?;
                if self
                    .automation
                    .CompareElements(&current, &root)
                    .map_err(|_| invalid())?
                    .as_bool()
                {
                    return Ok(());
                }
                current = walker.GetParentElement(&current).map_err(|_| invalid())?;
            }
        }
        Err(invalid())
    }
}
