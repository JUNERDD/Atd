use super::Overlay;
use crate::win32::dpi_geometry::pixels;
use serde::Serialize;
use std::cell::{Cell, RefCell};
use windows::Win32::{
    Foundation::{POINT, RECT},
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON},
        WindowsAndMessaging::*,
    },
};
#[path = "../../../mini_panel/snap.rs"]
mod snap;
pub(crate) use snap::{Anchor, Side};
use snap::{Monitor, Placement, dimensions, find_display, layout, monitor_at, snap};

const TIMER: usize = 0x4154_0e41;
const FRAME_MS: u32 = 16;
const FRACTION: i64 = 10_000;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum MiniMode {
    Tucked,
    Expanded,
    Commands,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum MiniIcon {
    Atd,
    NewTask,
    Screenshot,
    Commands,
    Activity,
    Collapse,
    Label,
}

#[derive(Default)]
pub(crate) struct State {
    anchor: RefCell<Option<Anchor>>,
    finished: RefCell<Option<Anchor>>,
    dimensions: Cell<Option<(i32, i32)>>,
    drag: Cell<Option<Drag>>,
}

#[derive(Clone, Copy)]
struct Drag {
    x: i64,
    y: i64,
    origin: POINT,
    moved: bool,
}

impl Overlay {
    pub(crate) fn configure_edge(&self, anchor: Option<Anchor>) {
        self.edge
            .anchor
            .replace(Some(anchor.filter(Anchor::valid).unwrap_or_default()));
    }

    pub(super) fn edge_placement(&self, width_dip: i32, height_dip: i32) -> Option<Placement> {
        let binding = self.edge.anchor.borrow();
        let anchor = binding.as_ref()?;
        let monitor = anchor
            .monitor()
            .and_then(find_display)
            .or_else(|| {
                self.bounds
                    .get()
                    .and_then(|_| Monitor::of_window(self.hwnd))
            })
            .or_else(Monitor::under_cursor)?;
        self.edge.dimensions.set(Some((width_dip, height_dip)));
        Some(layout(&monitor, anchor, width_dip, height_dip))
    }

    pub(super) fn begin_edge_drag(&self) -> bool {
        if !self.ready() || self.edge.anchor.borrow().is_none() || self.dragging_edge() {
            return false;
        }
        let Some(cursor) = cursor() else { return false };
        let mut bounds = RECT::default();
        // SAFETY: The live HWND belongs to this overlay. Only the actual left button is queried.
        unsafe {
            if GetWindowRect(self.hwnd, &mut bounds).is_err()
                || GetAsyncKeyState(i32::from(VK_LBUTTON.0)) >= 0
                || cursor.x < bounds.left
                || cursor.x >= bounds.right
                || cursor.y < bounds.top
                || cursor.y >= bounds.bottom
            {
                return false;
            }
            if SetTimer(Some(self.hwnd), TIMER, FRAME_MS, None) == 0 {
                return false;
            }
        }
        let offset = |p: i32, low: i32, high: i32| {
            i64::from(p - low) * FRACTION / i64::from((high - low).max(1))
        };
        self.edge.drag.set(Some(Drag {
            x: offset(cursor.x, bounds.left, bounds.right),
            y: offset(cursor.y, bounds.top, bounds.bottom),
            origin: cursor,
            moved: false,
        }));
        self.action.take();
        true
    }

    pub(crate) fn dragging_edge(&self) -> bool {
        self.edge.drag.get().is_some()
    }

    pub(super) fn edge_timer(&self, id: usize) -> bool {
        if id != TIMER {
            return false;
        }
        let Some(mut drag) = self.edge.drag.get() else {
            return true;
        };
        let Some((dw, dh)) = self.edge.dimensions.get() else {
            self.cancel_edge_drag();
            return true;
        };
        let Some(pointer) = cursor() else {
            self.cancel_edge_drag();
            return true;
        };
        // SAFETY: These are synchronous queries of two fixed physical keys during this drag.
        let (escape, pressed) = unsafe {
            (
                GetAsyncKeyState(i32::from(VK_ESCAPE.0)) < 0,
                GetAsyncKeyState(i32::from(VK_LBUTTON.0)) < 0,
            )
        };
        if escape || !self.current() || !self.visible.get() {
            self.cancel_edge_drag();
            if let Some(placement) = self.edge_placement(dw, dh) {
                let _ = self.edge_move(placement);
            }
            return true;
        }
        let delta = pointer
            .x
            .abs_diff(drag.origin.x)
            .max(pointer.y.abs_diff(drag.origin.y));
        if !drag.moved && delta < 4 {
            if !pressed {
                self.cancel_edge_drag();
            }
            return true;
        }
        drag.moved = true;
        self.edge.drag.set(Some(drag));
        let Some(monitor) = monitor_at(pointer) else {
            self.cancel_edge_drag();
            return true;
        };
        let (width, height) = dimensions(&monitor, dw, dh);
        let left = pointer.x - (i64::from(width) * drag.x / FRACTION) as i32;
        let top = pointer.y - (i64::from(height) * drag.y / FRACTION) as i32;
        if pressed {
            let prior = self
                .edge
                .anchor
                .borrow()
                .as_ref()
                .map_or(Side::Right, |anchor| anchor.side());
            if !self.edge_move(Placement {
                left,
                top,
                width,
                height,
                dpi: monitor.dpi,
                side: prior,
            }) {
                self.cancel_edge_drag();
            }
        } else {
            self.cancel_edge_drag();
            let anchor = snap(&monitor, left + width / 2, top + height / 2);
            if self.edge_move(layout(&monitor, &anchor, dw, dh)) {
                self.edge.anchor.replace(Some(anchor.clone()));
                self.edge.finished.replace(Some(anchor));
                if let Ok(app) = self.windows.app() {
                    (app.wake)();
                }
            }
        }
        true
    }

    pub(super) fn cancel_edge_drag(&self) {
        if self.edge.drag.take().is_some() {
            // SAFETY: Only the timer this overlay created on its live HWND can be stopped here.
            let _ = unsafe { KillTimer(Some(self.hwnd), TIMER) };
            self.action.take();
        }
    }

    pub(crate) fn take_edge_anchor(&self) -> Option<Anchor> {
        self.edge.finished.borrow_mut().take()
    }

    fn edge_move(&self, p: Placement) -> bool {
        // SAFETY: Only this owned overlay moves, without changing its focus or Z order.
        let placed = unsafe {
            SetWindowPos(
                self.hwnd,
                None,
                p.left,
                p.top,
                p.width,
                p.height,
                SWP_NOACTIVATE | SWP_NOZORDER,
            )
        }
        .is_ok();
        if placed {
            self.bounds.set(Some((p.width, p.height)));
            if let Some(composition) = self.composition.borrow().as_ref() {
                composition.resize(RECT {
                    left: 0,
                    top: 0,
                    right: p.width,
                    bottom: p.height,
                });
            }
            super::window::round(self.hwnd, p.width, p.height, pixels(16.0, p.dpi));
        }
        placed
    }
}

fn cursor() -> Option<POINT> {
    let mut point = POINT::default();
    // SAFETY: The output remains local throughout the synchronous Win32 query.
    unsafe { GetCursorPos(&mut point) }.ok()?;
    Some(point)
}
