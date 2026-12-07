use super::{
    chrome_drag::permits_drag,
    composition::signed_point,
    dpi_geometry::{Rect, pixels},
    paint::paint,
    placement::Monitor,
    system_menu::QUIT_MENU_ID,
    windows::{Surface, Window, WindowEvent},
};
use std::{ffi::c_void, mem::size_of, rc::Rc};
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::{Dwm::DwmDefWindowProc, Gdi::ScreenToClient},
        System::LibraryLoader::GetModuleHandleW,
        UI::{HiDpi::*, WindowsAndMessaging::*},
    },
    core::{PCWSTR, Result, w},
};

const CLASS: PCWSTR = w!("Atd.Native.Window");
pub(super) const PASTE_FILES: u32 = WM_APP + 2;

pub fn register() -> Result<()> {
    // SAFETY: Called on the UI STA before HWND creation; the class strings are static.
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let instance = HINSTANCE(GetModuleHandleW(PCWSTR::null())?.0);
        let class = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: CS_DBLCLKS,
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            lpszClassName: CLASS,
            ..Default::default()
        };
        if RegisterClassExW(&class) == 0 {
            return Err(windows::core::Error::from_thread());
        }
    }
    Ok(())
}

pub fn create(window: &Rc<Window>, title: &str, frame: Rect) -> Result<()> {
    let title: Vec<u16> = title.encode_utf16().chain([0]).collect();
    let (style, extended) = window.surface.style(window.presentation);
    // SAFETY: The title is terminated and the borrowed Rc remains alive through CreateWindowExW.
    // WM_NCCREATE retains an owned count and WM_NCDESTROY releases it.
    unsafe {
        let instance = HINSTANCE(GetModuleHandleW(PCWSTR::null())?.0);
        let hwnd = CreateWindowExW(
            extended,
            CLASS,
            PCWSTR(title.as_ptr()),
            style,
            frame.x,
            frame.y,
            frame.width,
            frame.height,
            None,
            None,
            Some(instance),
            Some(Rc::as_ptr(window).cast::<c_void>()),
        )?;
        if let Err(error) = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        ) {
            let _ = DestroyWindow(hwnd);
            return Err(error);
        }
    }
    Ok(())
}

pub fn place(hwnd: HWND, frame: Rect) {
    // SAFETY: Caller owns a live top-level HWND on this STA; no pointer parameters are supplied.
    let _ = unsafe {
        SetWindowPos(
            hwnd,
            None,
            frame.x,
            frame.y,
            frame.width,
            frame.height,
            SWP_NOACTIVATE | SWP_NOZORDER,
        )
    };
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == WM_NCCREATE {
        // SAFETY: CREATESTRUCTW points to the initialized synchronous CreateWindowExW payload.
        let params = unsafe { &*(lparam.0 as *const CREATESTRUCTW) };
        let pointer = params.lpCreateParams.cast::<Window>();
        if pointer.is_null() {
            return LRESULT(0);
        }
        // SAFETY: This retains the borrowed Rc for the lifetime of the HWND's user data.
        unsafe {
            Rc::increment_strong_count(pointer);
            (*pointer).hwnd.set(hwnd);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, pointer as isize);
        }
        // SAFETY: Win32 performs its regular initialization including the window text.
        return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
    }

    // SAFETY: Only this WndProc writes GWLP_USERDATA and it is read on the owning STA.
    let pointer = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Window };
    if pointer.is_null() {
        // SAFETY: Ordinary default processing on an actual Win32 callback.
        return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
    }
    // SAFETY: Keep the window alive across nested message dispatch even when it is destroyed.
    let window = unsafe {
        Rc::increment_strong_count(pointer);
        Rc::from_raw(pointer)
    };
    if message == WM_NCDESTROY {
        // SAFETY: The original user-data count is transferred exactly once here.
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            drop(Rc::from_raw(pointer));
        }
        window.release_native();
        window.hwnd.set(HWND::default());
        // SAFETY: Default finalization follows the original Win32 destroy callback.
        return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
    }
    if let Some(result) = handle(&window, message, wparam, lparam) {
        return result;
    }
    // SAFETY: Message and parameters are the original Win32 callback arguments.
    unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
}

fn handle(window: &Window, message: u32, wparam: WPARAM, lparam: LPARAM) -> Option<LRESULT> {
    let hwnd = window.hwnd.get();
    let emit = |event| (window.notify)(window, event);
    match message {
        WM_CLOSE => emit(WindowEvent::Close),
        PASTE_FILES if window.surface == Surface::Panel => window.paste(wparam.0),
        WM_SYSCOMMAND if wparam.0 == QUIT_MENU_ID => emit(WindowEvent::Quit),
        WM_QUERYENDSESSION => return Some(LRESULT(1)),
        WM_ENDSESSION if wparam.0 != 0 => emit(WindowEvent::Quit),
        WM_NCCALCSIZE if window.nonclient => adjust_client_when_maximized(hwnd, wparam, lparam),
        WM_NCHITTEST if window.nonclient => return Some(hit_test(window, wparam, lparam)),
        WM_NCMOUSEMOVE | WM_NCMOUSELEAVE if window.nonclient => {
            return dwm(hwnd, message, wparam, lparam);
        }
        WM_MOUSEACTIVATE if !window.takes_foreground() => {
            return Some(LRESULT(MA_NOACTIVATE as isize));
        }
        WM_DPICHANGED => {
            // SAFETY: WM_DPICHANGED lParam is a pointer to the suggested window RECT.
            let proposed = unsafe { *(lparam.0 as *const RECT) };
            place(hwnd, proposed.into());
            window.resize();
            emit(WindowEvent::DpiChanged);
        }
        WM_GETMINMAXINFO => minimum_size(window, lparam),
        WM_DISPLAYCHANGE => {
            emit(WindowEvent::DisplayChanged);
            return None;
        }
        WM_SETTINGCHANGE if wparam.0 == SPI_SETWORKAREA.0 as usize => {
            emit(WindowEvent::DisplayChanged);
            return None;
        }
        WM_SETTINGCHANGE
        | WM_THEMECHANGED
        | WM_DWMCOLORIZATIONCOLORCHANGED
        | WM_DWMCOMPOSITIONCHANGED => {
            emit(WindowEvent::AppearanceChanged);
            return None;
        }
        WM_EXITSIZEMOVE => emit(WindowEvent::PositionChanged),
        WM_ACTIVATE => {
            emit(WindowEvent::Active(wparam.0 as u16 != WA_INACTIVE as u16));
            return None;
        }
        WM_MOVE => {
            if let Some(view) = window.composition.borrow().clone() {
                view.parent_moved();
            }
            return None;
        }
        WM_SHOWWINDOW => {
            if let Some(view) = window.composition.borrow().clone() {
                view.visible(wparam.0 != 0);
            }
            emit(WindowEvent::Visibility(wparam.0 != 0));
            return None;
        }
        WM_SIZE => {
            window.resize();
            if let Some(view) = window.composition.borrow().clone() {
                view.visible(window.visible());
            }
            emit(WindowEvent::Visibility(window.visible()));
            return None;
        }
        WM_SETFOCUS => {
            // SAFETY: Foreground status can be queried without mutating HWND ownership.
            if unsafe { GetForegroundWindow() } == hwnd
                && let Some(view) = window.composition.borrow().clone()
            {
                view.focus();
            }
            return None;
        }
        WM_PAINT => paint(window),
        WM_ERASEBKGND => return Some(LRESULT(1)),
        WM_SETCURSOR if lparam.0 as u16 == HTCLIENT as u16 => {
            if window
                .composition
                .borrow()
                .as_ref()
                .is_some_and(|view| view.cursor())
            {
                return Some(LRESULT(1));
            }
            return None;
        }
        _ => {
            let view = window.composition.borrow().clone()?;
            if message == WM_LBUTTONDOWN {
                if matches!(window.surface, Surface::Panel | Surface::Settings) {
                    crate::widgets::record_press(hwnd);
                }
                if !window.takes_foreground() {
                    window.record_keyboard_click();
                }
            }
            return view
                .mouse(hwnd, message, wparam, lparam)
                .then_some(LRESULT(0));
        }
    }
    Some(LRESULT(0))
}

fn adjust_client_when_maximized(hwnd: HWND, wparam: WPARAM, lparam: LPARAM) {
    // SAFETY: IsZoomed only reads window state for the live HWND.
    if !unsafe { IsZoomed(hwnd).as_bool() } {
        return;
    }
    if let Some(monitor) = Monitor::of_window(hwnd) {
        let work = monitor.work;
        let rect = RECT {
            left: work.x,
            top: work.y,
            right: work.x + work.width,
            bottom: work.y + work.height,
        };
        // SAFETY: WM_NCCALCSIZE supplies either a RECT or NCCALCSIZE_PARAMS by contract.
        unsafe {
            if wparam.0 == 0 {
                *(lparam.0 as *mut RECT) = rect;
            } else {
                (*(lparam.0 as *mut NCCALCSIZE_PARAMS)).rgrc[0] = rect;
            }
        }
    }
}

fn minimum_size(window: &Window, lparam: LPARAM) {
    if let Some(monitor) = Monitor::of_window(window.hwnd.get()) {
        // SAFETY: WM_GETMINMAXINFO lParam points to initialized mutable MINMAXINFO.
        let info = unsafe { &mut *(lparam.0 as *mut MINMAXINFO) };
        info.ptMinTrackSize.x = pixels(window.minimum.width, monitor.dpi).min(monitor.work.width);
        info.ptMinTrackSize.y = pixels(window.minimum.height, monitor.dpi).min(monitor.work.height);
    }
}

fn hit_test(window: &Window, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let hwnd = window.hwnd.get();
    if let Some(result) = dwm(hwnd, WM_NCHITTEST, wparam, lparam)
        && result.0 != HTCLIENT as isize
        && result.0 != HTNOWHERE as isize
    {
        return result;
    }
    let screen = signed_point(lparam);
    let mut local = screen;
    let mut bounds = RECT::default();
    // SAFETY: Both out parameters are initialized and belong to a live HWND.
    let (dpi, maximized) = unsafe {
        if !ScreenToClient(hwnd, &mut local).as_bool() || GetClientRect(hwnd, &mut bounds).is_err()
        {
            return LRESULT(HTNOWHERE as isize);
        }
        (GetDpiForWindow(hwnd).max(96), IsZoomed(hwnd).as_bool())
    };
    if !maximized {
        // SAFETY: These are documented per-DPI metrics without pointer parameters.
        let (x, y) = unsafe {
            let pad = GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
            (
                GetSystemMetricsForDpi(SM_CXSIZEFRAME, dpi) + pad,
                GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi) + pad,
            )
        };
        let left = local.x < x;
        let right = local.x >= bounds.right - x;
        let top = local.y < y;
        let bottom = local.y >= bounds.bottom - y;
        let resize = match (left, right, top, bottom) {
            (true, _, true, _) => HTTOPLEFT,
            (_, true, true, _) => HTTOPRIGHT,
            (true, _, _, true) => HTBOTTOMLEFT,
            (_, true, _, true) => HTBOTTOMRIGHT,
            (true, _, _, _) => HTLEFT,
            (_, true, _, _) => HTRIGHT,
            (_, _, true, _) => HTTOP,
            (_, _, _, true) => HTBOTTOM,
            _ => HTCLIENT,
        };
        if resize != HTCLIENT {
            return LRESULT(resize as isize);
        }
    }
    if permits_drag(local.x, local.y, bounds.right, dpi)
        && window.drag.borrow().contains(hwnd, screen)
    {
        LRESULT(HTCAPTION as isize)
    } else {
        LRESULT(HTCLIENT as isize)
    }
}

fn dwm(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> Option<LRESULT> {
    let mut result = LRESULT::default();
    // SAFETY: Called with genuine Win32 callback coordinates and writable outcome storage.
    unsafe { DwmDefWindowProc(hwnd, message, wparam, lparam, &mut result).as_bool() }
        .then_some(result)
}
