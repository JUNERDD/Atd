use super::dpi_geometry::pixels;

#[cfg(windows)]
use super::dpi_geometry::dips;
#[cfg(windows)]
use serde::Deserialize;
#[cfg(windows)]
use serde_json::Value;
#[cfg(windows)]
use windows::Win32::{
    Foundation::{HWND, POINT},
    Graphics::Gdi::ScreenToClient,
    UI::HiDpi::GetDpiForWindow,
};

const TITLE_HEIGHT: f64 = 52.0;
const CONTROL_WIDTH: f64 = 138.0;

/// Client-area caption hits stop before the system controls at every scale, even on a
/// minimum-width 320 DIP window. DWM caption controls and resize borders are resolved before this.
pub fn permits_drag(x: i32, y: i32, client_width: i32, dpi: u32) -> bool {
    x >= 0
        && y >= 0
        && x < client_width - pixels(CONTROL_WIDTH, dpi)
        && y < pixels(TITLE_HEIGHT, dpi)
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug, Deserialize)]
struct DragRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(windows)]
#[derive(Debug, Default)]
pub struct DragRegions(Vec<DragRect>);

#[cfg(windows)]
impl DragRegions {
    pub fn update(&mut self, params: &Value) {
        self.0 = params
            .get("rects")
            .and_then(|value| serde_json::from_value(value.clone()).ok())
            .unwrap_or_default();
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }

    pub fn contains(&self, hwnd: HWND, mut point: POINT) -> bool {
        // SAFETY: The point is writable and belongs to the live caller's HWND.
        let dpi = unsafe {
            if !ScreenToClient(hwnd, &mut point).as_bool() {
                return false;
            }
            GetDpiForWindow(hwnd).max(96)
        };
        let (x, y) = (dips(point.x, dpi), dips(point.y, dpi));
        self.0.iter().any(|rect| {
            x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ends_caption_drag_at_the_controls_on_a_320_dip_window() {
        for (width, dpi, button_boundary) in [(320, 96, 182), (480, 144, 273)] {
            assert!(permits_drag(button_boundary - 1, 25, width, dpi));
            assert!(!permits_drag(button_boundary, 25, width, dpi));
            assert!(!permits_drag(width - 1, 25, width, dpi));
        }
    }

    #[test]
    fn ends_caption_drag_below_52_dip_at_both_scales() {
        for (width, dpi, title_bottom) in [(320, 96, 52), (480, 144, 78)] {
            assert!(permits_drag(16, title_bottom - 1, width, dpi));
            assert!(!permits_drag(16, title_bottom, width, dpi));
            assert!(!permits_drag(16, -1, width, dpi));
            assert!(!permits_drag(-1, 16, width, dpi));
        }
    }
}
