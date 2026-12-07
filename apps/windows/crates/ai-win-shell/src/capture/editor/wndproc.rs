use super::{Action, Draft, Mark, PREVIEW_PIXELS, Point, Region, State, Tool, controls::BOTTOM};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    Graphics::Gdi::{GetStockObject, HDC, NULL_BRUSH, SetBkMode, SetTextColor, TRANSPARENT},
    UI::{
        Controls::DRAWITEMSTRUCT,
        Input::KeyboardAndMouse::{
            GetKeyState, ReleaseCapture, SetCapture, VK_CONTROL, VK_ESCAPE, VK_RETURN, VK_SHIFT,
        },
        WindowsAndMessaging::*,
    },
};

pub(super) unsafe extern "system" fn handle(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
) -> LRESULT {
    if msg == WM_NCCREATE {
        // SAFETY: CreateWindowExW passes the owning editor's stable state in CREATESTRUCTW.
        let data = unsafe { &*(lp.0 as *const CREATESTRUCTW) };
        // SAFETY: The allocated box stays live through the window's WM_NCDESTROY.
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, data.lpCreateParams as isize);
        }
        return LRESULT(1);
    }
    // SAFETY: The pointer is set only from owned CREATESTRUCT data and cleared on NCDESTROY.
    let state = unsafe { (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const State).as_ref() };
    if let Some(state) = state {
        match msg {
            WM_NCDESTROY => {
                state.live.set(false);
                // SAFETY: The current editor owns and is destroying this window.
                unsafe {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                }
            }
            WM_CLOSE => {
                state.enqueue(Action::Cancel);
                return LRESULT(0);
            }
            WM_ERASEBKGND => return LRESULT(1),
            WM_SIZE => {
                state.layout(hwnd);
                return LRESULT(0);
            }
            WM_GETMINMAXINFO => {
                // SAFETY: Windows supplies writable MINMAXINFO for this synchronous message.
                let info = unsafe { &mut *(lp.0 as *mut MINMAXINFO) };
                info.ptMinTrackSize.x = 510;
                info.ptMinTrackSize.y = 300;
                return LRESULT(0);
            }
            WM_COMMAND => {
                let id = wp.0 & 0xffff;
                let source = HWND(lp.0 as *mut core::ffi::c_void);
                if wp.0 >> 16 == 0
                    && let Some(action) = state
                        .controls
                        .borrow()
                        .as_ref()
                        .and_then(|c| c.action(id, source))
                {
                    state.enqueue(action);
                }
                return LRESULT(0);
            }
            WM_DRAWITEM => {
                // SAFETY: Windows supplies DRAWITEMSTRUCT for an owner-draw child.
                if let Some(draw) = unsafe { (lp.0 as *const DRAWITEMSTRUCT).as_ref() }
                    && let Ok(controls) = state.controls.try_borrow()
                    && let Some(controls) = controls.as_ref()
                {
                    let data = state.data.borrow();
                    if controls.owner_draw(draw, data.tool, data.style) {
                        return LRESULT(1);
                    }
                }
            }
            WM_SETCURSOR => {
                let child = HWND(wp.0 as *mut core::ffi::c_void);
                if state
                    .controls
                    .try_borrow()
                    .ok()
                    .as_deref()
                    .and_then(|c| c.as_ref())
                    .is_some_and(|controls| controls.has_button(child))
                {
                    // SAFETY: Only an enabled native child button receives the built-in hand cursor.
                    unsafe {
                        if windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled(child)
                            .as_bool()
                            && let Ok(hand) = LoadCursorW(None, IDC_HAND)
                        {
                            SetCursor(Some(hand));
                            return LRESULT(1);
                        }
                    }
                }
                if child == hwnd
                    && lp.0 as u16 == HTCLIENT as u16
                    && let Some(kind) = state.canvas_cursor(hwnd)
                {
                    // SAFETY: The cursor is an OS-owned handle for a native image editing role.
                    unsafe {
                        if let Ok(cursor) = LoadCursorW(None, kind) {
                            SetCursor(Some(cursor));
                            return LRESULT(1);
                        }
                    }
                }
            }
            WM_CTLCOLORSTATIC => {
                let dc = HDC(wp.0 as *mut core::ffi::c_void);
                // SAFETY: The static control supplied its paint DC for this call.
                unsafe {
                    SetBkMode(dc, TRANSPARENT);
                    SetTextColor(dc, windows::Win32::Foundation::COLORREF(0x00efefef));
                    return LRESULT(GetStockObject(NULL_BRUSH).0 as isize);
                }
            }
            WM_PAINT => {
                state.paint(hwnd);
                return LRESULT(0);
            }
            WM_KEYDOWN => {
                if let Some(action) = shortcut(wp.0 as u16) {
                    state.enqueue(action);
                    return LRESULT(0);
                }
            }
            WM_LBUTTONDOWN => {
                let began = state.down(hwnd, point(lp));
                // SAFETY: A current primary-button drag can capture its own editor HWND.
                if began {
                    // SAFETY: An accepted primary-button drag owns this editor HWND.
                    unsafe {
                        SetCapture(hwnd);
                    }
                }
                return LRESULT(0);
            }
            WM_MOUSEMOVE => {
                state.motion(hwnd, point(lp));
                return LRESULT(0);
            }
            WM_LBUTTONUP => {
                state.up(hwnd, point(lp));
                // SAFETY: The editor has completed a capture from its own previous down event.
                unsafe {
                    if windows::Win32::UI::Input::KeyboardAndMouse::GetCapture() == hwnd {
                        let _ = ReleaseCapture();
                    }
                }
                return LRESULT(0);
            }
            WM_CAPTURECHANGED => {
                if state.data.borrow_mut().drag.take().is_some() {
                    State::invalidate(hwnd);
                }
                return LRESULT(0);
            }
            _ => {}
        }
    }
    // SAFETY: The native window procedure receives exactly the original message.
    unsafe { DefWindowProcW(hwnd, msg, wp, lp) }
}

impl State {
    fn canvas_cursor(&self, hwnd: HWND) -> Option<windows::core::PCWSTR> {
        let data = self.data.try_borrow().ok()?;
        let mut pos = windows::Win32::Foundation::POINT::default();
        // SAFETY: This reads the current desktop's position and maps it into the owned editor.
        unsafe {
            GetCursorPos(&mut pos).ok()?;
            if !windows::Win32::Graphics::Gdi::ScreenToClient(hwnd, &mut pos).as_bool() {
                return None;
            }
        }
        if data.drag.is_some()
            || data
                .canvas
                .source_at(Point { x: pos.x, y: pos.y }, data.history.crop(), false)
                .is_some()
        {
            Some(if data.tool == Tool::Text && !data.selection.active {
                IDC_IBEAM
            } else {
                IDC_CROSS
            })
        } else {
            None
        }
    }

    fn down(&self, hwnd: HWND, point: Point) -> bool {
        let mut data = self.data.borrow_mut();
        let Some(point) = data.canvas.source_at(point, data.history.crop(), false) else {
            return false;
        };
        let controls_ref = self.controls.borrow();
        let Some(controls) = controls_ref.as_ref() else {
            return false;
        };
        self.cancel_text();
        if data.selection.active {
            let crop = data.history.crop();
            data.selection.pick(point, crop, controls);
            data.drag = Some(Draft::new(point));
            return true;
        }
        if data.tool == Tool::Text {
            data.save_text(controls);
            data.annotation = Some(point);
            controls.result_text("");
        } else if data.tool == Tool::Number {
            let mark = Mark::Number(point, data.history.next_number(), data.style);
            data.add_mark(mark, controls);
        } else {
            data.drag = Some(Draft::new(point));
            return true;
        }
        let text = data.tool == Tool::Text;
        drop(data);
        drop(controls_ref);
        self.layout(hwnd);
        if text && let Some(controls) = self.controls.borrow().as_ref() {
            controls.focus_text();
        }
        false
    }

    fn motion(&self, hwnd: HWND, point: Point) {
        let mut data = self.data.borrow_mut();
        let tool = data.tool;
        let source = data.canvas.source_at(point, data.history.crop(), true);
        if let (Some(drag), Some(source)) = (data.drag.as_mut(), source) {
            drag.update(source, tool);
            Self::invalidate(hwnd);
        }
    }

    fn up(&self, hwnd: HWND, point: Point) {
        let mut data = self.data.borrow_mut();
        let Some(mut drag) = data.drag.take() else {
            return;
        };
        let crop = data.history.crop();
        let Some(end) = data.canvas.source_at(point, crop, true) else {
            return;
        };
        drag.update(end, data.tool);
        if let Some(controls) = self.controls.borrow().as_ref() {
            if data.selection.active {
                let region = drag.region();
                if region.width() > 0 || region.height() > 0 {
                    data.selection.select(region, crop, controls);
                }
            } else if let Some(mark) = drag.mark(data.tool, data.style) {
                data.add_mark(mark, controls);
            }
        }
        drop(data);
        self.layout(hwnd);
    }

    fn paint(&self, hwnd: HWND) {
        let mut data = self.data.borrow_mut();
        let strip = self.controls.borrow().as_ref().map(|c| c.strip);
        let crop = data.history.crop();
        let preview = if let Some(regions) = data.selection.preview() {
            Some(Mark::SensitiveMosaic(regions.to_vec()))
        } else if data.selection.active || data.tool == Tool::Crop {
            None
        } else {
            data.drag
                .as_ref()
                .and_then(|drag| drag.mark(data.tool, data.style))
        };
        let showing_draft = preview.is_some();
        if data.repaint || showing_draft {
            if let Ok(rendered) = data.history.render(PREVIEW_PIXELS, preview.as_ref()) {
                data.preview = Some(rendered);
            }
            data.repaint = showing_draft;
        }
        let outline = data
            .selection
            .range
            .or_else(|| {
                (data.selection.active || data.tool == Tool::Crop)
                    .then(|| data.drag.as_ref().map(Draft::region))
                    .flatten()
            })
            .map(|r| {
                Region::new(
                    data.canvas.screen_at(r.low, crop),
                    data.canvas.screen_at(r.high, crop),
                )
            });
        let super::Data {
            canvas, preview, ..
        } = &mut *data;
        canvas.paint(hwnd, preview.as_ref(), BOTTOM, strip, outline);
    }
}

fn point(lp: LPARAM) -> Point {
    Point {
        x: (lp.0 as u16 as i16) as i32,
        y: ((lp.0 >> 16) as u16 as i16) as i32,
    }
}

fn shortcut(vk: u16) -> Option<Action> {
    // SAFETY: Query only fixed modifier keys for the focused editor's key event.
    let held = |key: u16| unsafe { GetKeyState(i32::from(key)) < 0 };
    Some(match vk {
        n if n == VK_ESCAPE.0 => Action::Cancel,
        n if n == VK_RETURN.0 => Action::Save,
        0x5a if held(VK_CONTROL.0) => {
            if held(VK_SHIFT.0) {
                Action::Redo
            } else {
                Action::Undo
            }
        }
        0x59 if held(VK_CONTROL.0) => Action::Redo,
        0x56 => Action::Tool(Tool::Crop),
        0x52 => Action::Tool(Tool::Rectangle),
        0x4f => Action::Tool(Tool::Ellipse),
        0x41 => Action::Tool(Tool::Arrow),
        0x4c => Action::Tool(Tool::Line),
        0x50 => Action::Tool(Tool::Pen),
        0x48 => Action::Tool(Tool::Highlight),
        0x54 => Action::Tool(Tool::Text),
        0x4d => Action::Tool(Tool::Mosaic),
        0x53 => Action::Tool(Tool::Spotlight),
        0x4e => Action::Tool(Tool::Number),
        _ => return None,
    })
}
