use serde::{Deserialize, Serialize};

const STANDARD_DPI: f64 = 96.0;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

impl Size {
    pub const fn new(width: f64, height: f64) -> Self {
        Self { width, height }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Placement {
    #[default]
    BottomRight,
    Center,
    LastPosition,
}

/// Relative to the selected monitor's work area. The desktop position itself remains in pixels:
/// negative virtual-desktop origins must never be scaled with the local monitor's DPI.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct PanelOffset {
    pub left: f64,
    pub top: f64,
}

pub fn pixels(dips: f64, dpi: u32) -> i32 {
    (dips * f64::from(dpi) / STANDARD_DPI).round() as i32
}

pub fn dips(pixels: i32, dpi: u32) -> f64 {
    f64::from(pixels) * STANDARD_DPI / f64::from(dpi)
}

pub fn constrain(area: Rect, rect: Rect) -> Rect {
    let width = rect.width.clamp(1, area.width.max(1));
    let height = rect.height.clamp(1, area.height.max(1));
    Rect {
        x: rect.x.clamp(area.x, area.x + area.width.max(1) - width),
        y: rect.y.clamp(area.y, area.y + area.height.max(1) - height),
        width,
        height,
    }
}

pub fn offset(area: Rect, frame: Rect, dpi: u32) -> PanelOffset {
    PanelOffset {
        left: dips(frame.x - area.x, dpi),
        top: dips(frame.y - area.y, dpi),
    }
}

pub fn frame(
    area: Rect,
    dpi: u32,
    size: Size,
    minimum: Size,
    placement: Placement,
    saved: Option<PanelOffset>,
) -> Rect {
    let margin = pixels(16.0, dpi);
    let width = pixels(size.width.max(minimum.width), dpi);
    let height = pixels(size.height.max(minimum.height), dpi);
    let (x, y) = match (placement, saved) {
        (Placement::BottomRight, _) => (
            area.x + area.width - width - margin,
            area.y + area.height - height - margin,
        ),
        (Placement::LastPosition, Some(offset)) => (
            area.x + pixels(offset.left, dpi),
            area.y + pixels(offset.top, dpi),
        ),
        _ => (
            area.x + (area.width - width).div_euclid(2),
            area.y + (area.height - height).div_euclid(2),
        ),
    };
    constrain(
        area,
        Rect {
            x,
            y,
            width,
            height,
        },
    )
}

#[cfg(windows)]
impl From<windows::Win32::Foundation::RECT> for Rect {
    fn from(rect: windows::Win32::Foundation::RECT) -> Self {
        Self {
            x: rect.left,
            y: rect.top,
            width: rect.right - rect.left,
            height: rect.bottom - rect.top,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect {
        x: -1920,
        y: -360,
        width: 1920,
        height: 1040,
    };
    const SIZE: Size = Size::new(500.0, 680.0);
    const MINIMUM: Size = Size::new(320.0, 400.0);

    #[test]
    fn docks_with_scaled_margin_on_negative_desktop_origin() {
        assert_eq!(
            frame(AREA, 144, SIZE, MINIMUM, Placement::BottomRight, None),
            Rect {
                x: -774,
                y: -360,
                width: 750,
                height: 1020
            },
        );
    }

    #[test]
    fn restores_work_area_relative_offset_after_dpi_change() {
        let prior = Rect {
            x: -1780,
            y: -330,
            width: 500,
            height: 680,
        };
        let offset = offset(AREA, prior, 96);
        let new_area = Rect {
            y: -1200,
            height: 1100,
            ..AREA
        };
        assert_eq!(
            frame(
                new_area,
                144,
                SIZE,
                MINIMUM,
                Placement::LastPosition,
                Some(offset)
            ),
            Rect {
                x: -1710,
                y: -1155,
                width: 750,
                height: 1020
            },
        );
    }

    #[test]
    fn uses_the_available_area_when_smaller_than_minimum() {
        let area = Rect {
            x: -300,
            y: 100,
            width: 300,
            height: 420,
        };
        assert_eq!(
            frame(area, 144, SIZE, MINIMUM, Placement::Center, None),
            area
        );
    }
}
