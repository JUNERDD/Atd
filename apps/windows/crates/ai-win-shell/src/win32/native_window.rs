use std::ffi::c_void;
use windows::{
    Win32::{
        Foundation::{ERROR_CLASS_ALREADY_EXISTS, HINSTANCE, HWND, LPARAM},
        Graphics::Gdi::{BLACK_BRUSH, GetStockObject, HBRUSH},
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
    core::{HRESULT, HSTRING, PCWSTR},
};

#[derive(Debug)]
pub(crate) struct Spec<'a> {
    pub class: PCWSTR,
    pub class_style: WNDCLASS_STYLES,
    pub procedure: WNDPROC,
    pub cursor: bool,
    pub black_background: bool,
    pub extended: WINDOW_EX_STYLE,
    pub style: WINDOW_STYLE,
    pub title: &'a str,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub parent: Option<HWND>,
    pub param: Option<*const c_void>,
    pub exclude_from_capture: bool,
}

#[derive(Debug)]
pub(crate) struct NativeWindow {
    hwnd: HWND,
    class: PCWSTR,
    instance: HINSTANCE,
}

impl NativeWindow {
    /// Registers the private window class safely (`ERROR_CLASS_ALREADY_EXISTS` verified via
    /// `GetClassInfoW` + `fn_addr_eq`), creates the HWND, and optionally applies
    /// `WDA_EXCLUDEFROMCAPTURE`.
    ///
    /// # Safety
    /// If `spec.param` is `Some(ptr)`, the caller must keep `ptr` alive until this `NativeWindow`
    /// is destroyed (and declare `NativeWindow` before the pointed-to allocation in owning structs).
    pub(crate) unsafe fn create(spec: Spec<'_>) -> Result<Self, String> {
        // SAFETY: Class name and WNDPROC are static; caller guarantees `spec.param` lifetime.
        unsafe {
            let instance = HINSTANCE(GetModuleHandleW(None).map_err(|err| err.to_string())?.0);
            register_class(
                instance,
                spec.class,
                spec.class_style,
                spec.procedure,
                spec.cursor,
                spec.black_background,
            )?;
            let mut window = Self {
                hwnd: HWND::default(),
                class: spec.class,
                instance,
            };
            let title = HSTRING::from(spec.title);
            window.hwnd = CreateWindowExW(
                spec.extended,
                spec.class,
                PCWSTR(title.as_ptr()),
                spec.style,
                spec.x,
                spec.y,
                spec.width,
                spec.height,
                spec.parent,
                None,
                Some(instance),
                spec.param,
            )
            .map_err(|err| err.to_string())?;
            if spec.exclude_from_capture {
                SetWindowDisplayAffinity(window.hwnd, WDA_EXCLUDEFROMCAPTURE)
                    .map_err(|err| err.to_string())?;
            }
            Ok(window)
        }
    }

    pub(crate) fn hwnd(&self) -> HWND {
        self.hwnd
    }

    pub(crate) fn show(&self, activate: bool) {
        if !self.hwnd.is_invalid() {
            // SAFETY: The HWND belongs to this STA-owned NativeWindow.
            unsafe {
                let _ = ShowWindow(
                    self.hwnd,
                    if activate { SW_SHOW } else { SW_SHOWNOACTIVATE },
                );
            }
        }
    }

    pub(crate) fn close(&mut self) {
        if !self.hwnd.is_invalid() {
            // SAFETY: The window was created on this STA and is destroyed synchronously.
            unsafe {
                let _ = DestroyWindow(std::mem::take(&mut self.hwnd));
            }
        }
    }

    /// Marks the HWND already destroyed (e.g. after `WM_NCDESTROY`) so `Drop` skips
    /// `DestroyWindow` while still attempting `UnregisterClassW`.
    pub(crate) fn forget_hwnd(&mut self) {
        self.hwnd = HWND::default();
    }
}

impl Drop for NativeWindow {
    fn drop(&mut self) {
        self.close();
        // SAFETY: All HWNDs owned by this wrapper are destroyed before attempting unregister.
        // Windows keeps the class registered while another instance of the same class lives.
        let _ = unsafe { UnregisterClassW(self.class, Some(self.instance)) };
    }
}

/// Registers a private `WNDCLASSW`, tolerating `ERROR_CLASS_ALREADY_EXISTS` only when
/// `GetClassInfoW` confirms the existing class uses the exact same `WNDPROC`.
///
/// # Safety
/// `name` and `procedure` must be process-static and valid for the lifetime of the class.
pub(crate) unsafe fn register_class(
    instance: HINSTANCE,
    name: PCWSTR,
    style: WNDCLASS_STYLES,
    procedure: WNDPROC,
    cursor: bool,
    black_background: bool,
) -> Result<(), String> {
    // SAFETY: Caller supplies a valid module handle and static class name/window procedure.
    unsafe {
        let class = WNDCLASSW {
            style,
            lpfnWndProc: procedure,
            hInstance: instance,
            lpszClassName: name,
            hCursor: if cursor {
                LoadCursorW(None, IDC_ARROW).unwrap_or_default()
            } else {
                HCURSOR::default()
            },
            hbrBackground: if black_background {
                HBRUSH(GetStockObject(BLACK_BRUSH).0)
            } else {
                HBRUSH::default()
            },
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            let error = windows::core::Error::from_thread();
            let mut existing = WNDCLASSW::default();
            if error.code() != HRESULT::from_win32(ERROR_CLASS_ALREADY_EXISTS.0)
                || GetClassInfoW(Some(instance), name, &mut existing).is_err()
                || !existing
                    .lpfnWndProc
                    .zip(class.lpfnWndProc)
                    .is_some_and(|(found, intended)| std::ptr::fn_addr_eq(found, intended))
            {
                return Err(error.to_string());
            }
        }
        Ok(())
    }
}

/// Stores `CREATESTRUCTW::lpCreateParams` into `GWLP_USERDATA` during `WM_NCCREATE`.
///
/// # Safety
/// Must be called only from a `WM_NCCREATE` handler with the `LPARAM` supplied by Windows.
pub(crate) unsafe fn store_create_param(hwnd: HWND, lparam: LPARAM) {
    // SAFETY: Windows passes a valid `*const CREATESTRUCTW` during WM_NCCREATE.
    unsafe {
        let create = &*(lparam.0 as *const CREATESTRUCTW);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
    }
}

/// Clears `GWLP_USERDATA` to `0` during `WM_NCDESTROY` so no late message dereferences state.
pub(crate) fn clear_userdata(hwnd: HWND) {
    // SAFETY: Clearing GWLP_USERDATA to 0 is always safe for an owned HWND on its STA.
    unsafe {
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
    }
}

/// Reads a previously stored state pointer from `GWLP_USERDATA`.
///
/// # Safety
/// The pointer stored via `store_create_param` must point to a live `T` until `clear_userdata`.
pub(crate) unsafe fn userdata<'a, T>(hwnd: HWND) -> Option<&'a T> {
    // SAFETY: Caller ensures `GWLP_USERDATA` holds either 0 or a valid `*const T` for `'a`.
    unsafe { (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const T).as_ref() }
}
