use super::Bounds;
use std::mem::size_of;
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::{
        Dwm::{DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
        Gdi::ClientToScreen,
    },
    UI::{
        HiDpi::{
            DPI_AWARENESS_PER_MONITOR_AWARE, GetAwarenessFromDpiAwarenessContext, GetDpiForWindow,
            GetThreadDpiAwarenessContext,
        },
        WindowsAndMessaging::{GetClientRect, GetWindowRect, IsIconic, IsWindowVisible},
    },
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Geometry {
    frame: Rect,
    window: Rect,
    client: Rect,
    dpi: u32,
}

impl Geometry {
    pub(super) fn read(window: HWND) -> Option<Self> {
        let mut frame = RECT::default();
        let mut outer = RECT::default();
        let mut client = RECT::default();
        let mut cloaked = 1u32;
        // SAFETY: The supplied HWND is independently checked before and after this observation.
        // Every DWM/Get*Rect output is initialized and exactly sized.
        let dpi = unsafe {
            if GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext())
                != DPI_AWARENESS_PER_MONITOR_AWARE
                || IsIconic(window).as_bool()
                || !IsWindowVisible(window).as_bool()
            {
                return None;
            }
            DwmGetWindowAttribute(
                window,
                DWMWA_CLOAKED,
                (&raw mut cloaked).cast(),
                size_of::<u32>() as u32,
            )
            .ok()?;
            if cloaked != 0 {
                return None;
            }
            DwmGetWindowAttribute(
                window,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                (&raw mut frame).cast(),
                size_of::<RECT>() as u32,
            )
            .ok()?;
            GetWindowRect(window, &mut outer).ok()?;
            GetClientRect(window, &mut client).ok()?;
            GetDpiForWindow(window)
        };
        if dpi == 0 {
            return None;
        }
        let mut first = POINT {
            x: client.left,
            y: client.top,
        };
        let mut last = POINT {
            x: client.right,
            y: client.bottom,
        };
        // SAFETY: Converts the two corners of this verified client to physical desktop points
        // on the per-monitor-aware thread. Do not infer a scale or inset.
        let converted = unsafe {
            ClientToScreen(window, &mut first).as_bool()
                && ClientToScreen(window, &mut last).as_bool()
        };
        if !converted {
            return None;
        }
        let frame = Rect::from(frame);
        let window = Rect::from(outer);
        let client = Rect {
            left: first.x,
            top: first.y,
            right: last.x,
            bottom: last.y,
        };
        (window.contains(frame) && frame.contains(client) && client.size().is_some()).then_some(
            Self {
                frame,
                window,
                client,
                dpi,
            },
        )
    }

    pub(super) fn owns_uia_root(self, rect: RECT) -> bool {
        let root = Rect::from(rect);
        root == self.frame || root == self.window
    }

    pub(super) fn matches_frame(self, width: u32, height: u32) -> bool {
        let size = Some((width, height));
        if self.frame.size() != size || u64::from(width) * u64::from(height) > 32_000_000 {
            return false;
        }
        [self.window, self.client]
            .into_iter()
            .all(|rect| rect.size() != size || rect == self.frame)
    }

    pub(super) fn frame_bounds(self) -> Option<Bounds> {
        let (right, bottom) = self.frame.size()?;
        Some(Bounds {
            left: 0,
            top: 0,
            right,
            bottom,
        })
    }

    pub(super) fn bounds(self, rectangle: RECT) -> Option<Bounds> {
        let rect = Rect::from(rectangle);
        if !self.frame.contains(rect) {
            return None;
        }
        let (width, height) = rect.size()?;
        if width < 2 || height < 2 {
            return None;
        }
        let left = u32::try_from(rect.left.checked_sub(self.frame.left)?).ok()?;
        let top = u32::try_from(rect.top.checked_sub(self.frame.top)?).ok()?;
        Some(Bounds {
            left,
            top,
            right: left.checked_add(width)?,
            bottom: top.checked_add(height)?,
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl From<RECT> for Rect {
    fn from(rect: RECT) -> Self {
        Self {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
        }
    }
}

impl Rect {
    fn size(self) -> Option<(u32, u32)> {
        let w = self.right.checked_sub(self.left)?;
        let h = self.bottom.checked_sub(self.top)?;
        (w > 0 && h > 0).then_some((w as u32, h as u32))
    }

    fn contains(self, rect: Self) -> bool {
        self.left <= rect.left
            && self.top <= rect.top
            && rect.right <= self.right
            && rect.bottom <= self.bottom
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn translates_negative_physical_origin_and_never_clips_or_scales() {
        let visible = rect(-2000, 30, -1600, 480).into();
        let geometry = Geometry {
            frame: visible,
            client: rect(-1999, 60, -1601, 470).into(),
            window: rect(-2008, 30, -1592, 488).into(),
            dpi: 144,
        };
        assert!(geometry.matches_frame(400, 450));
        assert!(!geometry.matches_frame(416, 458));
        assert!(geometry.owns_uia_root(rect(-2008, 30, -1592, 488)));
        assert_eq!(
            geometry.bounds(rect(-1980, 70, -1910, 88)),
            Some(Bounds {
                left: 20,
                top: 40,
                right: 90,
                bottom: 58
            })
        );
        assert!(geometry.bounds(rect(-2001, 70, -1910, 88)).is_none());
    }

    #[test]
    fn frame_size_that_can_begin_at_two_different_origins_is_ambiguous() {
        let geometry = Geometry {
            frame: rect(0, 0, 800, 600).into(),
            client: rect(0, 0, 800, 580).into(),
            window: rect(1, 0, 801, 600).into(),
            dpi: 96,
        };
        assert!(!geometry.matches_frame(800, 600));
    }
}
