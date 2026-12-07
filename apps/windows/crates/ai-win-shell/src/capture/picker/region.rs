mod paint;
use super::super::{
    editor::{
        canvas::Canvas,
        window::{Kind, Window},
    },
    interactive,
    texture::Pixels,
};
use super::Area;
use ai_win_core::localization::Locale;
use std::cell::{Cell, RefCell};
use windows::{
    Win32::{
        Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::*,
        UI::{
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, ReleaseCapture, SetCapture, TME_LEAVE, TRACKMOUSEEVENT,
                TrackMouseEvent, VK_ESCAPE,
            },
            WindowsAndMessaging::*,
        },
    },
    core::w,
};

pub(in crate::capabilities::surfaces::capture) struct RegionPick {
    window: Window,
    state: Box<State>,
}

struct State {
    pixels: RefCell<Option<Pixels>>,
    canvas: RefCell<Canvas>,
    start: Cell<Option<(i32, i32)>>,
    end: Cell<(i32, i32)>,
    result: Cell<Option<Area>>,
    cancelled: Cell<bool>,
    destroyed: Cell<bool>,
    display: Cell<RECT>,
    zh: bool,
    targets: Vec<Area>,
    highlight: Cell<Option<Area>>,
    tracking: Cell<bool>,
}

impl RegionPick {
    pub fn open(owner: HWND, pixels: Pixels, locale: Locale) -> Result<Self, String> {
        Self::with_targets(owner, pixels, locale, Vec::new())
    }

    pub fn with_targets(
        owner: HWND,
        pixels: Pixels,
        locale: Locale,
        targets: Vec<Area>,
    ) -> Result<Self, String> {
        let monitor = crate::win32::windows::monitor_at_cursor()
            .ok_or("No display for the selected image.")?;
        let screen = monitor.screen;
        let state = Box::new(State {
            pixels: RefCell::new(Some(pixels)),
            canvas: RefCell::default(),
            start: Cell::default(),
            end: Cell::default(),
            result: Cell::default(),
            cancelled: Cell::new(false),
            destroyed: Cell::new(false),
            display: Cell::default(),
            zh: locale == Locale::SimplifiedChinese,
            targets,
            highlight: Cell::default(),
            tracking: Cell::default(),
        });
        let kind = Kind {
            class: w!("AtdFrozenSourcePicker"),
            procedure: Some(proc),
            extended: WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
            style: WS_POPUP,
            width: screen.width,
            height: screen.height,
        };
        let window = Window::open(
            if state.zh {
                "已选来源"
            } else {
                "Chosen source"
            },
            owner,
            std::ptr::from_ref(state.as_ref()).cast(),
            kind,
        )?;
        // SAFETY: Show only our nonactivating picker on the physical monitor under the pointer.
        unsafe {
            SetWindowPos(
                window.hwnd,
                Some(HWND_TOPMOST),
                screen.x,
                screen.y,
                screen.width,
                screen.height,
                SWP_NOACTIVATE,
            )
        }
        .map_err(|e| e.to_string())?;
        window.show(false);
        Ok(Self { window, state })
    }

    pub fn poll(&mut self) -> Result<Option<(Pixels, Area)>, String> {
        // SAFETY: Observe only Escape while this visible, explicitly started selection is live.
        let escape = unsafe { GetAsyncKeyState(i32::from(VK_ESCAPE.0)) } < 0;
        if self.state.cancelled.get() || self.state.destroyed.get() || !interactive() || escape {
            return Err("CANCELLED".into());
        }
        let Some(area) = self.state.result.take() else {
            return Ok(None);
        };
        let pixels = self
            .state
            .pixels
            .take()
            .ok_or("This image selection expired.")?;
        area.crop(pixels).map(|image| Some((image, area)))
    }
}

impl Drop for RegionPick {
    fn drop(&mut self) {
        if self.state.destroyed.get() {
            self.window.hwnd = HWND::default();
        } else {
            self.window.close();
        }
    }
}

impl State {
    fn source_point(&self, p: (i32, i32), clamp: bool) -> Option<(u32, u32)> {
        let rect = self.display.get();
        let data = self.pixels.borrow();
        let image = data.as_ref()?;
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        if w <= 0
            || h <= 0
            || (!clamp
                && (p.0 < rect.left || p.1 < rect.top || p.0 >= rect.right || p.1 >= rect.bottom))
        {
            return None;
        }
        Some((
            ((p.0 - rect.left).clamp(0, w) as u64 * u64::from(image.width) / w as u64) as u32,
            ((p.1 - rect.top).clamp(0, h) as u64 * u64::from(image.height) / h as u64) as u32,
        ))
    }
    fn finish(&self, point: (i32, i32)) {
        let Some(start) = self.start.take() else {
            return;
        };
        let Some((x, y)) = self.source_point(start, false) else {
            return;
        };
        let data = self.pixels.borrow();
        let Some(image) = data.as_ref() else { return };
        if start.0.abs_diff(point.0).max(start.1.abs_diff(point.1)) < 4 {
            if let Some(area) = self.highlight.get()
                && Area::under(&self.targets, (x, y)) == Some(area)
                && self
                    .source_point(point, false)
                    .and_then(|p| Area::under(&self.targets, p))
                    == Some(area)
            {
                self.result.set(Some(area));
            }
        } else if let Some((u, v)) = self.source_point(point, true)
            && x != u
            && y != v
        {
            self.result.set(Some(Area {
                source: (image.width, image.height),
                left: x.min(u),
                top: y.min(v),
                right: x.max(u),
                bottom: y.max(v),
            }));
        }
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_NCCREATE {
        // SAFETY: Window::open passes the address of State, retained through synchronous destruction.
        unsafe {
            SetWindowLongPtrW(
                hwnd,
                GWLP_USERDATA,
                (*(lp.0 as *const CREATESTRUCTW)).lpCreateParams as isize,
            );
        }
        return LRESULT(1);
    }
    // SAFETY: Only the owning STA accesses the state established at WM_NCCREATE.
    let state = unsafe { (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const State).as_ref() };
    if let Some(state) = state {
        let point = (lp.0 as i16 as i32, (lp.0 >> 16) as i16 as i32);
        match msg {
            WM_PAINT => {
                state.paint(hwnd);
                return LRESULT(0);
            }
            WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
            WM_SETCURSOR => {
                // SAFETY: Select a shared Windows cursor for this picker.
                unsafe {
                    if let Ok(c) = LoadCursorW(None, IDC_CROSS) {
                        SetCursor(Some(c));
                    }
                }
                return LRESULT(1);
            }
            WM_LBUTTONDOWN if state.source_point(point, false).is_some() => {
                state.start.set(Some(point));
                state.end.set(point);
                // SAFETY: Only route the current pointer drag to the visible owned HWND.
                unsafe {
                    SetCapture(hwnd);
                }
                return LRESULT(0);
            }
            WM_LBUTTONUP => {
                state.finish(point);
                // SAFETY: End only this picker's pointer drag and request a local repaint.
                unsafe {
                    if windows::Win32::UI::Input::KeyboardAndMouse::GetCapture() == hwnd {
                        let _ = ReleaseCapture();
                    }
                    let _ = InvalidateRect(Some(hwnd), None, false);
                }
                return LRESULT(0);
            }
            WM_MOUSEMOVE => {
                let candidate = state
                    .source_point(point, false)
                    .and_then(|p| Area::under(&state.targets, p));
                let changed = state.highlight.replace(candidate) != candidate;
                if !state.tracking.get() && !state.targets.is_empty() {
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: hwnd,
                        ..Default::default()
                    };
                    // SAFETY: This STA owns the HWND, and Windows copies the request synchronously.
                    state
                        .tracking
                        .set(unsafe { TrackMouseEvent(&mut track) }.is_ok());
                }
                if state.start.get().is_none() && !changed {
                    return LRESULT(0);
                }
                state.end.set(point);
                // SAFETY: Request a local repaint of the current selection.
                let _ = unsafe { InvalidateRect(Some(hwnd), None, false) };
                return LRESULT(0);
            }
            windows::Win32::UI::Controls::WM_MOUSELEAVE => {
                state.tracking.set(false);
                state.highlight.take();
                // SAFETY: Clear only this frozen picker’s hover outline.
                let _ = unsafe { InvalidateRect(Some(hwnd), None, false) };
                return LRESULT(0);
            }
            WM_LBUTTONDBLCLK if state.source_point(point, false).is_some() => {
                if let Some(frame) = state.pixels.borrow().as_ref() {
                    state
                        .result
                        .set(Some(Area::full((frame.width, frame.height))));
                }
                return LRESULT(0);
            }
            WM_CAPTURECHANGED => {
                state.start.take();
            }
            WM_DISPLAYCHANGE | WM_CLOSE | WM_RBUTTONDOWN => {
                state.cancelled.set(true);
                return LRESULT(0);
            }
            WM_NCDESTROY => {
                state.destroyed.set(true);
                // SAFETY: Prevent subsequent callbacks from observing a destroyed picker's state.
                unsafe {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                }
            }
            _ => {}
        }
    }
    // SAFETY: Unhandled native messages continue to the default window procedure.
    unsafe { DefWindowProcW(hwnd, msg, wp, lp) }
}
