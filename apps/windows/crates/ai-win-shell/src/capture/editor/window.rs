use std::ffi::c_void;
use windows::{
    Win32::{
        Foundation::{ERROR_CLASS_ALREADY_EXISTS, HINSTANCE, HWND},
        Graphics::Gdi::{BLACK_BRUSH, GetStockObject, HBRUSH},
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
    core::{HSTRING, PCWSTR},
};

pub(in crate::capabilities::surfaces::capture) struct Window {
    pub hwnd: HWND,
    class: PCWSTR,
    instance: HINSTANCE,
}

impl Window {
    pub fn open(title: &str, owner: HWND, ptr: *const c_void, kind: Kind) -> Result<Self, String> {
        let monitor =
            crate::win32::windows::monitor_at_cursor().ok_or("No Windows display is available.")?;
        let work = monitor.work;
        let w = kind.width.min(work.width - 16).max(1);
        let h = kind.height.min(work.height - 16).max(1);
        let caption = HSTRING::from(title);
        // SAFETY: The callbacks and names are static. Each caller keeps ptr's box alive until
        // after its HWND is destroyed. The only permitted parent is the caller's owner HWND.
        unsafe {
            let instance = HINSTANCE(GetModuleHandleW(None).map_err(|err| err.to_string())?.0);
            let class = WNDCLASSW {
                style: CS_DBLCLKS,
                lpfnWndProc: kind.procedure,
                hInstance: instance,
                lpszClassName: kind.class,
                hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
                hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                let error = windows::core::Error::from_thread();
                let mut existing = WNDCLASSW::default();
                if error.code() != windows::core::HRESULT::from_win32(ERROR_CLASS_ALREADY_EXISTS.0)
                    || GetClassInfoW(Some(instance), kind.class, &mut existing).is_err()
                    || !existing
                        .lpfnWndProc
                        .zip(class.lpfnWndProc)
                        .is_some_and(|(found, intended)| std::ptr::fn_addr_eq(found, intended))
                {
                    return Err(error.to_string());
                }
            }
            let mut window = Self {
                hwnd: HWND::default(),
                class: kind.class,
                instance,
            };
            window.hwnd = CreateWindowExW(
                kind.extended,
                kind.class,
                PCWSTR(caption.as_ptr()),
                kind.style,
                work.x + (work.width - w) / 2,
                work.y + (work.height - h) / 2,
                w,
                h,
                Some(owner),
                None,
                Some(instance),
                Some(ptr),
            )
            .map_err(|err| err.to_string())?;
            if let Err(error) = SetWindowDisplayAffinity(window.hwnd, WDA_EXCLUDEFROMCAPTURE) {
                return Err(error.to_string());
            }
            Ok(window)
        }
    }

    pub fn show(&self, activate: bool) {
        // SAFETY: The caller owns the live box and the editor HWND before showing it.
        unsafe {
            let _ = ShowWindow(
                self.hwnd,
                if activate { SW_SHOW } else { SW_SHOWNOACTIVATE },
            );
        }
    }

    pub fn close(&mut self) {
        if !self.hwnd.is_invalid() {
            // SAFETY: The window was created on the current STA and is destroyed synchronously.
            unsafe {
                let _ = DestroyWindow(std::mem::take(&mut self.hwnd));
            }
        }
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        self.close();
        // SAFETY: All windows for this private class have been destroyed on this STA.
        // If another pinned preview is alive, Windows leaves its class registered until
        // that preview also closes and releases the same class.
        let _ = unsafe { UnregisterClassW(self.class, Some(self.instance)) };
    }
}

pub(in crate::capabilities::surfaces::capture) struct Kind {
    pub class: PCWSTR,
    pub procedure: WNDPROC,
    pub extended: WINDOW_EX_STYLE,
    pub style: WINDOW_STYLE,
    pub width: i32,
    pub height: i32,
}
