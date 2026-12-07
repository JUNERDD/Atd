use crate::win32::dpi_geometry::pixels;
pub(crate) use crate::win32::placement::Monitor;
use serde::{Deserialize, Serialize};
use windows::Win32::Foundation::POINT;

const FRACTION: i64 = 10_000;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Side {
    Left,
    #[default]
    Right,
}

impl Side {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Right => "right",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Anchor {
    monitor: Option<String>,
    side: Side,
    center: u16,
}

impl Default for Anchor {
    fn default() -> Self {
        Self {
            monitor: None,
            side: Side::Right,
            center: 5_000,
        }
    }
}

impl Anchor {
    pub(crate) fn monitor(&self) -> Option<&str> {
        self.monitor.as_deref()
    }
    pub(crate) fn side(&self) -> Side {
        self.side
    }
    pub(crate) fn valid(&self) -> bool {
        self.center <= FRACTION as u16
            && self.monitor.as_ref().is_none_or(|id| {
                !id.is_empty() && id.len() <= 1_024 && !id.chars().any(char::is_control)
            })
    }
}

pub(crate) struct Placement {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
    pub dpi: u32,
    pub side: Side,
}

pub(crate) fn dimensions(monitor: &Monitor, w: i32, h: i32) -> (i32, i32) {
    (
        pixels(f64::from(w.clamp(10, 1_100)), monitor.dpi)
            .min(monitor.work.width)
            .max(1),
        pixels(f64::from(h.clamp(28, 760)), monitor.dpi)
            .min(monitor.work.height)
            .max(1),
    )
}

pub(crate) fn layout(monitor: &Monitor, anchor: &Anchor, w: i32, h: i32) -> Placement {
    let (width, height) = dimensions(monitor, w, h);
    let work = monitor.work;
    let gap = pixels(if w <= 20 { 4.0 } else { 8.0 }, monitor.dpi).min((work.width - width).max(0));
    let left = match anchor.side {
        Side::Left => gap,
        Side::Right => work.width - width - gap,
    };
    let center =
        (i64::from(work.height) * i64::from(anchor.center.min(FRACTION as u16)) / FRACTION) as i32;
    let top = (center - height / 2).clamp(0, (work.height - height).max(0));
    Placement {
        left: work.x + left,
        top: work.y + top,
        width,
        height,
        dpi: monitor.dpi,
        side: anchor.side,
    }
}

pub(crate) fn snap(monitor: &Monitor, x: i32, y: i32) -> Anchor {
    let work = monitor.work;
    let center = i64::from(y - work.y) * FRACTION / i64::from(work.height.max(1));
    Anchor {
        monitor: monitor.key(),
        side: if x < work.x + work.width / 2 {
            Side::Left
        } else {
            Side::Right
        },
        center: center.clamp(0, FRACTION) as u16,
    }
}

pub(crate) fn monitor_at(point: POINT) -> Option<Monitor> {
    Monitor::at_point(point)
}

pub(crate) fn find_display(key: &str) -> Option<Monitor> {
    Monitor::find_by_key(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::win32::dpi_geometry::Rect;

    #[test]
    fn snaps_on_either_edge_of_a_negative_mixed_dpi_display_and_clamps_to_work_area() {
        let screen = Monitor::for_test(
            Rect {
                x: -2560,
                y: -200,
                width: 2560,
                height: 1400,
            },
            144,
            "negative".into(),
        );
        let left = snap(&screen, -2_550, -250);
        let right = snap(&screen, -100, 1300);
        assert_eq!((left.side, right.side), (Side::Left, Side::Right));
        let tucked = layout(&screen, &left, 12, 44);
        let expanded = layout(&screen, &right, 116, 180);
        assert_eq!(
            (tucked.left, tucked.top, tucked.width, tucked.height),
            (-2554, -200, 18, 66)
        );
        assert_eq!(
            (expanded.left, expanded.top, expanded.width, expanded.height),
            (-186, 930, 174, 270)
        );
    }
}
