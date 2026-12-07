use super::Uia;
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code};
use windows::Win32::UI::Accessibility::{IUIAutomationElement, UIA_IsPasswordPropertyId};
use windows::{
    Win32::{
        Foundation::{
            ERROR_SUCCESS, GetLastError, HWND, LPARAM, SetLastError, VARIANT_FALSE, VARIANT_TRUE,
        },
        System::Variant::{VARIANT, VT_BOOL},
        UI::WindowsAndMessaging::{
            ES_PASSWORD, EnumChildWindows, GA_PARENT, GWL_STYLE, GetAncestor, GetClassNameW,
            GetWindowLongPtrW, GetWindowThreadProcessId, IsWindowVisible, RealGetWindowClassW,
        },
    },
    core::BOOL,
};

pub(crate) fn native_input_blocked(hwnd: HWND) -> bool {
    if hwnd.is_invalid() {
        return true;
    }
    let mut class = [0; 64];
    // SAFETY: These queries only read fixed-size metadata of an HWND. No control content is
    // requested. The initialized array is writable for the whole call.
    unsafe {
        let length = GetClassNameW(hwnd, &mut class);
        if length <= 0 {
            return true;
        }
        let class = String::from_utf16_lossy(&class[..length as usize]).to_ascii_uppercase();
        if class != "EDIT" && !class.starts_with("RICHEDIT") {
            let mut real = [0; 64];
            let length = RealGetWindowClassW(hwnd, &mut real);
            if length == 0 {
                return true;
            }
            let class = String::from_utf16_lossy(&real[..length as usize]).to_ascii_uppercase();
            if class != "EDIT" && !class.starts_with("RICHEDIT") {
                return false;
            }
        }
        SetLastError(ERROR_SUCCESS);
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        (style == 0 && GetLastError() != ERROR_SUCCESS) || style & ES_PASSWORD as isize != 0
    }
}

pub(super) fn visible_password(window: HWND) -> bool {
    unsafe extern "system" fn check(hwnd: HWND, state: LPARAM) -> BOOL {
        // SAFETY: The state is caller-owned and EnumChildWindows is synchronous.
        unsafe {
            if IsWindowVisible(hwnd).as_bool() && native_input_blocked(hwnd) {
                *(state.0 as *mut bool) = true;
                return false.into();
            }
        }
        true.into()
    }

    let mut found = native_input_blocked(window);
    if !found {
        // SAFETY: The callback's state pointer is valid until the enumeration returns. Only
        // the selected window's native descendants are inspected.
        unsafe {
            let _ = EnumChildWindows(Some(window), Some(check), LPARAM((&raw mut found) as isize));
        }
    }
    found
}

pub(super) struct Path {
    elements: Vec<(IUIAutomationElement, Vec<HWND>)>,
}

impl Path {
    pub(super) fn require_native_owners(&self, root: HWND, pid: u32) -> Result<(), DriverFailure> {
        for (_, expected) in &self.elements {
            let Some(&owner) = expected.first() else {
                continue;
            };
            let current = native_path(owner, root, pid).map_err(|_| {
                DriverFailure::new(
                    Code::SecureInput,
                    "Native element ownership could not be verified",
                )
            })?;
            if current != *expected {
                return Err(DriverFailure::new(
                    Code::StaleElement,
                    "A native element ancestor changed",
                ));
            }
        }
        Ok(())
    }
}

impl Uia {
    pub(super) fn require_native_element(
        &self,
        path: &Path,
        native: HWND,
        observed: Option<&IUIAutomationElement>,
    ) -> Result<(), DriverFailure> {
        let stale = || {
            DriverFailure::new(
                Code::StaleElement,
                "The observed element does not own the exact native input control",
            )
        };
        let (element, owners) = path.elements.first().ok_or_else(stale)?;
        if owners.first() != Some(&native) {
            return Err(stale());
        }
        // SAFETY: Match the live UIA leaf and its snapshot identity to the UIA element of
        // the exact native child. A virtual leaf in a host window cannot use this route.
        unsafe {
            let canonical = self
                .automation
                .ElementFromHandle(native)
                .map_err(|_| stale())?;
            if !self
                .automation
                .CompareElements(element, &canonical)
                .is_ok_and(|same| same.as_bool())
                || observed.is_some_and(|observed| {
                    !self
                        .automation
                        .CompareElements(element, observed)
                        .is_ok_and(|same| same.as_bool())
                })
            {
                return Err(stale());
            }
        }
        Ok(())
    }

    pub(super) fn unprotected_path(
        &self,
        window: HWND,
        pid: u32,
        element: &IUIAutomationElement,
        code: Code,
    ) -> Result<Path, DriverFailure> {
        let invalid = || {
            DriverFailure::new(
                code,
                "The window does not own a verifiably unprotected input destination",
            )
        };
        let expected_pid = i32::try_from(pid)
            .ok()
            .filter(|&pid| pid > 0)
            .ok_or_else(invalid)?;
        // SAFETY: Compare each live ancestor to the selected HWND, including raw containers
        // omitted by the control-view cache. No ancestor content is read.
        unsafe {
            let root = self
                .automation
                .ElementFromHandle(window)
                .map_err(|_| invalid())?;
            let walker = self.automation.RawViewWalker().map_err(|_| invalid())?;
            let mut current = element.clone();
            let mut path = Vec::new();
            for _ in 0..64 {
                if current.CurrentProcessId().map_err(|_| invalid())? != expected_pid {
                    break;
                }
                let native = unprotected_owner(&current)?;
                let owners = native_path(native, window, pid).map_err(|owner_error| {
                    if owner_error == NativePathError::Outside {
                        invalid()
                    } else {
                        DriverFailure::new(
                            Code::SecureInput,
                            "A native input ancestor is protected or unknown",
                        )
                    }
                })?;
                let reached = self
                    .automation
                    .CompareElements(&current, &root)
                    .map_err(|_| invalid())?
                    .as_bool();
                path.push((current.clone(), owners));
                if reached {
                    return Ok(Path { elements: path });
                }
                current = walker.GetParentElement(&current).map_err(|_| invalid())?;
            }
        }
        Err(invalid())
    }

    pub(super) fn require_unchanged_path(
        &self,
        before: &Path,
        after: &Path,
    ) -> Result<(), DriverFailure> {
        let changed = || {
            DriverFailure::new(
                Code::StaleElement,
                "The UIA element's owner or ancestors changed before dispatch",
            )
        };
        if before.elements.len() != after.elements.len() {
            return Err(changed());
        }
        for ((old, old_owner), (new, new_owner)) in before.elements.iter().zip(&after.elements) {
            // SAFETY: Both validated path interfaces belong to the same COM apartment.
            let same = unsafe { self.automation.CompareElements(old, new) }
                .map_err(|_| changed())?
                .as_bool();
            if !same || old_owner != new_owner {
                return Err(changed());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum NativePathError {
    Protected,
    Unknown,
    Outside,
}

pub(super) fn native_path(
    mut native: HWND,
    window: HWND,
    pid: u32,
) -> Result<Vec<HWND>, NativePathError> {
    if native.0.is_null() {
        return Ok(Vec::new());
    }
    let mut path = Vec::new();
    // SAFETY: Walk only the borrowed native parent handles reported for the UIA element.
    // Stop at the verified root and never read ancestor contents.
    unsafe {
        for _ in 0..64 {
            let mut owner = 0;
            if GetWindowThreadProcessId(native, Some(&mut owner)) == 0
                || GetClassNameW(native, &mut [0; 64]) == 0
            {
                return Err(NativePathError::Unknown);
            }
            if owner != pid {
                return Err(NativePathError::Outside);
            }
            if native_input_blocked(native) {
                return Err(NativePathError::Protected);
            }
            path.push(native);
            if native == window {
                return Ok(path);
            }
            native = GetAncestor(native, GA_PARENT);
        }
    }
    Err(NativePathError::Outside)
}

pub(super) fn unprotected_owner(element: &IUIAutomationElement) -> Result<HWND, DriverFailure> {
    let denied = || {
        DriverFailure::new(
            Code::SecureInput,
            "Input is blocked for protected or unknown elements",
        )
    };
    // SAFETY: Read only native ownership and protection metadata. A null HWND is legitimate for
    // a virtual element; its owning path must still contain the selected root.
    unsafe {
        let password = element
            .GetCurrentPropertyValueEx(UIA_IsPasswordPropertyId, true)
            .map_err(|_| denied())?;
        if password_property(&password) != Some(false) {
            return Err(denied());
        }
        let owner = element.CurrentNativeWindowHandle().map_err(|_| denied())?;
        if !owner.0.is_null() && native_input_blocked(owner) {
            return Err(denied());
        }
        Ok(owner)
    }
}

fn password_property(value: &VARIANT) -> Option<bool> {
    // SAFETY: Read the bool union member only for the documented VARIANT_BOOL tag.
    unsafe {
        let raw = &*value.Anonymous.Anonymous;
        if raw.vt != VT_BOOL {
            return None;
        }
        match raw.Anonymous.boolVal {
            VARIANT_FALSE => Some(false),
            VARIANT_TRUE => Some(true),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_proof_accepts_only_explicit_uia_boolean_metadata() {
        assert_eq!(password_property(&VARIANT::from(false)), Some(false));
        assert_eq!(password_property(&VARIANT::from(true)), Some(true));
        assert_eq!(password_property(&VARIANT::default()), None);
        assert_eq!(password_property(&VARIANT::from(0_i32)), None);
    }
}
