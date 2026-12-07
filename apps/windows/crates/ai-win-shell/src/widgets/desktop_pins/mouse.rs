use super::*;
use windows::Win32::UI::Input::KeyboardAndMouse::SetCapture;

pub(super) fn mouse(state: &State, hwnd: HWND, msg: u32, keys: WPARAM, location: LPARAM) -> bool {
    match msg {
        WM_RBUTTONUP => {
            if let Some(menu) = state.menu.as_ref()
                && let Some(point) = pin_input::cursor()
            {
                menu((hwnd, point));
            }
            true
        }
        WM_LBUTTONDOWN => {
            let mut frame = RECT::default();
            if let Some(point) = pin_input::cursor()
                // SAFETY: The window remains live and its rectangle is copied on this STA.
                && unsafe { GetWindowRect(hwnd, &mut frame) }.is_ok()
            {
                state.drag.set(Some(Drag::new(frame, point)));
                state.moved.set(false);
                // SAFETY: The originating click was delivered to this live HWND.
                unsafe {
                    SetCapture(hwnd);
                }
            }
            true
        }
        WM_MOUSEMOVE if state.drag.get().is_some() => {
            if let (Some(drag), Some(point)) = (state.drag.get(), pin_input::cursor())
                && (state.moved.get() || drag.changed(point))
            {
                state.moved.set(true);
                place(state, drag.bounds(point));
            }
            true
        }
        WM_CAPTURECHANGED => {
            if let Some(drag) = state.drag.take() {
                place(state, drag.original);
            }
            false
        }
        WM_LBUTTONUP => {
            let drag = state.drag.take();
            // SAFETY: The card captured its own mouse and has ended that gesture.
            let _ = unsafe { ReleaseCapture() };
            if let Some(drag) = drag {
                if state.moved.get() {
                    let frame =
                        pin_input::cursor().map_or(drag.original, |point| drag.bounds(point));
                    (state.on_frame)((hwnd, frame));
                } else if let Some(view) = state.composition.borrow().as_ref() {
                    view.mouse(hwnd, WM_LBUTTONDOWN, WPARAM(1), location);
                    view.mouse(hwnd, WM_LBUTTONUP, keys, location);
                }
            }
            true
        }
        WM_MOUSEMOVE | WM_SETCURSOR => state.composition.borrow().as_ref().is_some_and(|view| {
            if msg == WM_SETCURSOR {
                view.cursor()
            } else {
                view.mouse(hwnd, msg, keys, location)
            }
        }),
        _ => false,
    }
}
