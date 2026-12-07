mod layout;
mod paint;
#[cfg(test)]
mod tests;

use crate::win32::{
    SystemAppearance, dpi_geometry,
    windows::{monitor_at_cursor, monitor_of},
};
use ai_win_core::localization::Locale;
use std::{
    cell::{Cell, RefCell},
    ptr,
};
use windows::{
    Win32::{
        Foundation::{ERROR_CLASS_ALREADY_EXISTS, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::{BeginPaint, EndPaint, InvalidateRect, PAINTSTRUCT},
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            HiDpi::GetDpiForWindow,
            Input::KeyboardAndMouse::{GetCapture, ReleaseCapture, SetCapture},
            WindowsAndMessaging::*,
        },
    },
    core::{HRESULT, HSTRING, w},
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum Frame {
    Countdown(u8),
    Key(String),
}

pub(super) struct Hud {
    hwnd: HWND,
    state: Box<State>,
}

struct State {
    frame: RefCell<Frame>,
    locale: Locale,
    painted: Cell<bool>,
    pressed: Cell<Option<usize>>,
    action: Cell<Option<usize>>,
    renderer: RefCell<paint::Renderer>,
    appearance: RefCell<SystemAppearance>,
    live: Cell<bool>,
}

impl Hud {
    pub(super) fn open(owner: HWND, locale: Locale, frame: Frame) -> Result<Self, String> {
        if owner.is_invalid() {
            return Err("The recording window is unavailable.".into());
        }
        let title = if locale == Locale::SimplifiedChinese {
            "录制屏幕"
        } else {
            "Record screen"
        };
        let state = Box::new(State {
            frame: RefCell::new(frame),
            locale,
            painted: Cell::new(false),
            pressed: Cell::default(),
            action: Cell::default(),
            renderer: RefCell::default(),
            appearance: RefCell::new(SystemAppearance::read()),
            live: Cell::new(true),
        });
        let hwnd = create(owner, title, &state).map_err(|e| e.to_string())?;
        let hud = Self { hwnd, state };
        // SAFETY: WDA_EXCLUDEFROMCAPTURE applies only to our new top-level HWND.
        unsafe { SetWindowDisplayAffinity(hud.hwnd, WDA_EXCLUDEFROMCAPTURE) }
            .map_err(|_| "Windows could not exclude the recording controls from capture.")?;
        hud.place(true)?;
        // SAFETY: Show the owned nonactivating HUD without moving foreground focus.
        unsafe {
            let _ = ShowWindow(hud.hwnd, SW_SHOWNOACTIVATE);
        }
        Ok(hud)
    }

    pub(super) fn present(&self, frame: Frame) -> Result<(), String> {
        if !self.state.live.get() {
            return Err("The recording display closed.".into());
        }
        let mut previous = self.state.frame.borrow_mut();
        if *previous != frame {
            let size_changed = std::mem::discriminant(&*previous) != std::mem::discriminant(&frame);
            *previous = frame;
            drop(previous);
            self.state.painted.set(false);
            self.state.pressed.take();
            self.state.action.take();
            if size_changed {
                self.place(false)?;
            }
            invalidate(self.hwnd);
        }
        Ok(())
    }

    fn place(&self, first: bool) -> Result<(), String> {
        place(self.hwnd, &self.state, first)
    }

    pub(super) fn ready(&self) -> bool {
        self.state.live.get() && self.state.painted.get()
    }

    pub(super) fn take_action(&self) -> Option<usize> {
        self.state.action.take()
    }
}

impl Drop for Hud {
    fn drop(&mut self) {
        if self.state.live.get() {
            // SAFETY: The owned box remains live until DestroyWindow completes on the STA.
            let _ = unsafe { DestroyWindow(self.hwnd) };
        }
    }
}

fn place(hwnd: HWND, state: &State, first: bool) -> Result<(), String> {
    let monitor = if first {
        monitor_at_cursor()
    } else {
        monitor_of(hwnd)
    }
    .ok_or("No display is available for recording controls.")?;
    let is_countdown = matches!(*state.frame.borrow(), Frame::Countdown(_));
    let position = layout::position(monitor.work, monitor.dpi, is_countdown);
    // SAFETY: The computed rectangle is in this display's physical coordinates.
    unsafe {
        SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            position.x,
            position.y,
            position.width,
            position.height,
            SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        )
    }
    .map_err(|e| e.to_string())
}

fn create(owner: HWND, title: &str, state: &State) -> windows::core::Result<HWND> {
    // SAFETY: The registered procedure and class name are process-static. The hidden HWND
    // stores the state pointer only for the lifetime of its owning Rust box.
    unsafe {
        let module = HINSTANCE(GetModuleHandleW(None)?.0);
        let name = w!("AtdNativeRecordingHud");
        let class = WNDCLASSW {
            lpfnWndProc: Some(receive),
            hInstance: module,
            lpszClassName: name,
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            let error = windows::core::Error::from_thread();
            let mut existing = WNDCLASSW::default();
            if error.code() != HRESULT::from_win32(ERROR_CLASS_ALREADY_EXISTS.0)
                || GetClassInfoW(Some(module), name, &mut existing).is_err()
                || !existing
                    .lpfnWndProc
                    .zip(class.lpfnWndProc)
                    .is_some_and(|(actual, intended)| std::ptr::fn_addr_eq(actual, intended))
            {
                return Err(error);
            }
        }
        CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
            name,
            &HSTRING::from(title),
            WS_POPUP,
            0,
            0,
            1,
            1,
            Some(owner),
            None,
            Some(module),
            Some(ptr::from_ref(state).cast()),
        )
    }
}

fn invalidate(hwnd: HWND) {
    // SAFETY: Queue a repaint on the HWND owned by this HUD.
    let _ = unsafe { InvalidateRect(Some(hwnd), None, false) };
}

fn draw(hwnd: HWND, state: &State) {
    let mut ps = PAINTSTRUCT::default();
    let mut client = RECT::default();
    // SAFETY: Begin/EndPaint and the render target use this live HWND on its own STA.
    unsafe {
        let _ = BeginPaint(hwnd, &mut ps);
        if GetClientRect(hwnd, &mut client).is_ok() {
            let dpi = GetDpiForWindow(hwnd).max(96);
            let scene = paint::Scene {
                client: dpi_geometry::Rect::from(client),
                dpi,
                frame: &state.frame.borrow(),
                locale: state.locale,
                pressed: state.pressed.get(),
            };
            let painted =
                state
                    .renderer
                    .borrow_mut()
                    .paint(hwnd, &scene, &state.appearance.borrow());
            state.painted.set(painted);
        }
        let _ = EndPaint(hwnd, &ps);
    }
}

fn hit(hwnd: HWND, state: &State, position: LPARAM) -> Option<usize> {
    if !state.painted.get() || !matches!(*state.frame.borrow(), Frame::Countdown(_)) {
        return None;
    }
    let mut client = RECT::default();
    // SAFETY: These fixed metadata reads cover only this HUD and its own DPI.
    let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
    // SAFETY: This procedure receives the live HUD handle and owns the output rectangle.
    unsafe { GetClientRect(hwnd, &mut client) }.ok()?;
    let xy = (
        i32::from(position.0 as u16 as i16),
        i32::from((position.0 >> 16) as u16 as i16),
    );
    layout::button_at(dpi_geometry::Rect::from(client), dpi, xy)
}

unsafe extern "system" fn receive(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if msg == WM_NCCREATE {
        // SAFETY: WM_NCCREATE points to the synchronous creation structure passed by create.
        let create = unsafe { &*(l.0 as *const CREATESTRUCTW) };
        // SAFETY: create() keeps this state alive through the final window message.
        unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize) };
        return LRESULT(1);
    }
    // SAFETY: The owning HUD keeps the state until this procedure releases the stored pointer.
    let state = unsafe { (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const State).as_ref() };
    if let Some(state) = state {
        match msg {
            WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
            WM_NCHITTEST if matches!(*state.frame.borrow(), Frame::Key(_)) => {
                return LRESULT(HTTRANSPARENT as isize);
            }
            WM_PAINT => {
                draw(hwnd, state);
                return LRESULT(0);
            }
            WM_ERASEBKGND => return LRESULT(1),
            WM_LBUTTONDOWN => {
                let action = hit(hwnd, state, l);
                state.pressed.set(action);
                if action.is_some() {
                    // SAFETY: This click belongs to our native window and both controls are local.
                    unsafe {
                        SetCapture(hwnd);
                    }
                    invalidate(hwnd);
                }
                return LRESULT(0);
            }
            WM_LBUTTONUP => {
                let down = state.pressed.take();
                let action = hit(hwnd, state, l);
                // SAFETY: Release only the capture this HUD owns.
                if unsafe { GetCapture() } == hwnd {
                    // SAFETY: The HUD still owns mouse capture on this thread.
                    let _ = unsafe { ReleaseCapture() };
                }
                if down.is_some() && down == action {
                    state.action.set(action);
                }
                invalidate(hwnd);
                return LRESULT(0);
            }
            WM_CANCELMODE | WM_CAPTURECHANGED => {
                state.pressed.take();
                invalidate(hwnd);
            }
            WM_CLOSE if matches!(*state.frame.borrow(), Frame::Countdown(_)) => {
                state.action.set(Some(1));
                return LRESULT(0);
            }
            WM_SETTINGCHANGE | WM_THEMECHANGED | WM_SYSCOLORCHANGE => {
                state.appearance.replace(SystemAppearance::read());
                invalidate(hwnd);
            }
            WM_DISPLAYCHANGE | WM_DPICHANGED => {
                let _ = place(hwnd, state, false);
                invalidate(hwnd);
            }
            WM_NCDESTROY => {
                state.live.set(false);
                // SAFETY: Detach the HUD state from its own HWND during final destruction.
                unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0) };
            }
            _ => {}
        }
    }
    // SAFETY: Unhandled messages use the owned HWND's default procedure.
    unsafe { DefWindowProcW(hwnd, msg, w, l) }
}
