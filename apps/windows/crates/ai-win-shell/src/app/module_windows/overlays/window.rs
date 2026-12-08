use super::{ModuleWindows, Overlay};
use std::{
    cell::RefCell,
    collections::HashMap,
    rc::{Rc, Weak},
};
use windows::{
    Win32::{
        Foundation::{
            ERROR_CLASS_ALREADY_EXISTS, GetLastError, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM,
        },
        Graphics::Gdi::{
            BeginPaint, CreateRoundRectRgn, CreateSolidBrush, DeleteObject, EndPaint, FillRect,
            PAINTSTRUCT, SetWindowRgn,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
    core::{Error, Result, w},
};

const ENVIRONMENT: u32 = WM_APP + 11;

thread_local! {
    static WINDOWS: RefCell<HashMap<usize, Weak<Overlay>>> = RefCell::default();
}

pub(super) fn create() -> Result<HWND> {
    // SAFETY: The local class is scoped to the shell executable. The window stays on this STA.
    unsafe {
        let instance = HINSTANCE(GetModuleHandleW(None)?.0);
        let name = w!("AtdScopedOverlay");
        let class = WNDCLASSW {
            hInstance: instance,
            lpszClassName: name,
            lpfnWndProc: Some(proc),
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
            return Err(Error::from_thread());
        }
        CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_NOREDIRECTIONBITMAP,
            name,
            w!("Atd"),
            WS_POPUP,
            0,
            0,
            1,
            1,
            None,
            None,
            Some(instance),
            None,
        )
    }
}

pub(super) fn bind(hwnd: HWND, overlay: &Rc<Overlay>) {
    WINDOWS.with_borrow_mut(|windows| windows.insert(hwnd.0 as usize, Rc::downgrade(overlay)));
}

pub(super) fn owns(overlay: &Overlay) -> bool {
    WINDOWS.with_borrow(|entries| {
        entries
            .get(&(overlay.hwnd.0 as usize))
            .is_some_and(|weak| std::ptr::eq(weak.as_ptr(), overlay))
    })
}

pub(super) fn refresh_all(windows: &ModuleWindows, display: bool) {
    WINDOWS.with_borrow(|entries| {
        for owner in entries.values().filter_map(Weak::upgrade) {
            if Rc::ptr_eq(&owner.windows.shared, &windows.shared) {
                queue_environment(owner.hwnd, display);
            }
        }
    });
}

fn queue_environment(hwnd: HWND, display: bool) {
    // SAFETY: A scalar private message queues work on the live overlay's owning STA.
    let _ = unsafe {
        PostMessageW(
            Some(hwnd),
            ENVIRONMENT,
            WPARAM(usize::from(display)),
            LPARAM(0),
        )
    };
}

pub(super) fn round(hwnd: HWND, width: i32, height: i32, radius: i32) {
    // SAFETY: Windows takes ownership of the region only when SetWindowRgn succeeds.
    unsafe {
        let r = CreateRoundRectRgn(0, 0, width + 1, height + 1, radius * 2, radius * 2);
        if !r.is_invalid() && SetWindowRgn(hwnd, Some(r), true) == 0 {
            let _ = DeleteObject(r.into());
        }
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if msg == WM_MOUSEACTIVATE {
        return LRESULT(MA_NOACTIVATE as isize);
    }
    if msg == WM_ERASEBKGND {
        return LRESULT(1);
    }
    if msg == WM_NCDESTROY {
        WINDOWS.with_borrow_mut(|windows| windows.remove(&(hwnd.0 as usize)));
    } else {
        let owner =
            WINDOWS.with_borrow(|windows| windows.get(&(hwnd.0 as usize)).and_then(Weak::upgrade));
        if let Some(owner) = owner {
            if msg == WM_PAINT {
                // SAFETY: This HWND is live during its paint callback. Each owned brush and
                // paint context is released in the same invocation.
                unsafe {
                    let mut paint = PAINTSTRUCT::default();
                    let dc = BeginPaint(hwnd, &mut paint);
                    let brush = CreateSolidBrush(owner.fill.get());
                    if !brush.is_invalid() {
                        if !dc.is_invalid() {
                            FillRect(dc, &paint.rcPaint, brush);
                        }
                        let _ = DeleteObject(brush.into());
                    }
                    let _ = EndPaint(hwnd, &paint);
                }
                return LRESULT(0);
            }
            match msg {
                ENVIRONMENT => {
                    owner.refresh_environment(w.0 == 1);
                    return LRESULT(0);
                }
                WM_DPICHANGED if !owner.dragging_edge() => {
                    // Native movement is committed before the queued monitor query. Keep
                    // the presentation's own DIP extent and anchor for its new DPI.
                    queue_environment(hwnd, true);
                    return LRESULT(0);
                }
                WM_DISPLAYCHANGE => queue_environment(hwnd, true),
                WM_THEMECHANGED | WM_SETTINGCHANGE => queue_environment(hwnd, false),
                _ => {}
            }
            if msg == WM_TIMER && owner.edge_timer(w.0) {
                return LRESULT(0);
            }
            if msg == WM_LBUTTONDOWN {
                owner.focus.pressed();
            }
            if msg == WM_MOUSEMOVE || msg == windows::Win32::UI::Controls::WM_MOUSELEAVE {
                let hovered = msg == WM_MOUSEMOVE;
                if owner.hovered.replace(hovered) != hovered
                    && let Ok(app) = owner.windows.app()
                {
                    (app.wake)();
                }
            }
            if msg == WM_CLOSE {
                owner.failed.set(true);
                owner.hide();
                if let Ok(app) = owner.windows.app() {
                    (app.wake)();
                }
                return LRESULT(0);
            }
            if let Some(comp) = owner.composition.borrow().clone() {
                if msg == WM_SETCURSOR {
                    if l.0 as u16 == HTCLIENT as u16 && comp.cursor() {
                        return LRESULT(1);
                    }
                } else if comp.mouse(hwnd, msg, w, l) {
                    return LRESULT(0);
                }
            }
        }
    }
    // SAFETY: Unhandled messages use the default procedure on their owning STA.
    unsafe { DefWindowProcW(hwnd, msg, w, l) }
}
