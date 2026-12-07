use crate::win32::dpi_geometry::{Rect, pixels};
use serde::{Deserialize, Serialize};
use std::mem::size_of;
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, POINT, RECT},
        Graphics::Gdi::{
            EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITOR_DEFAULTTONEAREST,
            MONITORINFOEXW, MonitorFromPoint, MonitorFromWindow,
        },
        UI::{
            HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI},
            WindowsAndMessaging::GetCursorPos,
        },
    },
    core::BOOL,
};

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
    pub(super) fn monitor(&self) -> Option<&str> {
        self.monitor.as_deref()
    }
    pub(super) fn side(&self) -> Side {
        self.side
    }
    pub(crate) fn valid(&self) -> bool {
        self.center <= FRACTION as u16
            && self.monitor.as_ref().is_none_or(|id| {
                !id.is_empty() && id.len() <= 1_024 && !id.chars().any(char::is_control)
            })
    }
}

pub(in crate::app::module_windows::overlays) struct Placement {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
    pub dpi: u32,
    pub side: Side,
}

pub(super) fn dimensions(monitor: &Monitor, w: i32, h: i32) -> (i32, i32) {
    (
        pixels(f64::from(w.clamp(10, 1_100)), monitor.dpi)
            .min(monitor.work.width)
            .max(1),
        pixels(f64::from(h.clamp(28, 760)), monitor.dpi)
            .min(monitor.work.height)
            .max(1),
    )
}

pub(super) fn layout(monitor: &Monitor, anchor: &Anchor, w: i32, h: i32) -> Placement {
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

pub(super) fn snap(monitor: &Monitor, x: i32, y: i32) -> Anchor {
    let work = monitor.work;
    let center = i64::from(y - work.y) * FRACTION / i64::from(work.height.max(1));
    Anchor {
        monitor: monitor.name.clone(),
        side: if x < work.x + work.width / 2 {
            Side::Left
        } else {
            Side::Right
        },
        center: center.clamp(0, FRACTION) as u16,
    }
}

pub(super) struct Monitor {
    work: Rect,
    pub dpi: u32,
    name: Option<String>,
}

impl Monitor {
    pub(super) fn of_window(hwnd: HWND) -> Option<Self> {
        // SAFETY: Only an owned live window is resolved; no foreign state is modified.
        let handle = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
        Self::read(handle)
    }

    pub(super) fn under_cursor() -> Option<Self> {
        let mut point = POINT::default();
        // SAFETY: The local output remains valid through the Win32 query.
        unsafe { GetCursorPos(&mut point) }.ok()?;
        monitor_at(point)
    }

    fn read(handle: HMONITOR) -> Option<Self> {
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        let mut x = 96;
        let mut y = 96;
        // SAFETY: The monitor structure is sized for the extra device name and DPI writes
        // to two stack slots. Reading monitor metadata does not manipulate another window.
        unsafe {
            if !GetMonitorInfoW(handle, &mut info.monitorInfo).as_bool() {
                return None;
            }
            let _ = GetDpiForMonitor(handle, MDT_EFFECTIVE_DPI, &mut x, &mut y);
        }
        let name = info
            .szDevice
            .iter()
            .position(|&unit| unit == 0)
            .and_then(|end| String::from_utf16(&info.szDevice[..end]).ok())
            .filter(|name| !name.is_empty());
        Some(Self {
            work: info.monitorInfo.rcWork.into(),
            dpi: if x == 0 { 96 } else { x },
            name,
        })
    }
}

pub(super) fn monitor_at(point: POINT) -> Option<Monitor> {
    // SAFETY: Win32 accepts signed physical coordinates on a mixed-DPI desktop.
    Monitor::read(unsafe { MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST) })
}

pub(super) fn find_display(key: &str) -> Option<Monitor> {
    struct Search<'a> {
        key: &'a str,
        found: Option<Monitor>,
    }
    let mut search = Search { key, found: None };
    unsafe extern "system" fn visit(handle: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
        // SAFETY: The system enumeration borrows the Search for this synchronous call only.
        let search = unsafe { &mut *(data.0 as *mut Search<'_>) };
        if let Some(monitor) = Monitor::read(handle)
            && monitor.name.as_deref() == Some(search.key)
        {
            search.found = Some(monitor);
            return BOOL(0);
        }
        BOOL(1)
    }
    // SAFETY: The callback borrows this writable stack slot only until enumeration returns.
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(visit),
            LPARAM(std::ptr::from_mut(&mut search) as isize),
        );
    }
    search.found
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snaps_on_either_edge_of_a_negative_mixed_dpi_display_and_clamps_to_work_area() {
        let screen = Monitor {
            work: Rect {
                x: -2560,
                y: -200,
                width: 2560,
                height: 1400,
            },
            dpi: 144,
            name: Some("negative".into()),
        };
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
