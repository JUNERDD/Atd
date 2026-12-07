use ai_win_core::localization::Locale;
use windows::{
    Win32::{
        Foundation::{COLORREF, HWND},
        Graphics::Gdi::InvalidateRect,
        UI::WindowsAndMessaging::{LWA_ALPHA, SetLayeredWindowAttributes, SetWindowTextW},
    },
    core::HSTRING,
};

const MINIMUM: u8 = 30;

#[derive(Clone, Copy)]
pub(super) struct Opacity {
    percent: u8,
    wheel: i32,
}

impl Default for Opacity {
    fn default() -> Self {
        Self {
            percent: 100,
            wheel: 0,
        }
    }
}

impl Opacity {
    pub(super) fn turn(&mut self, delta: i16) {
        let steps = wheel_steps(&mut self.wheel, delta);
        self.percent = (i32::from(self.percent) + steps * 10).clamp(i32::from(MINIMUM), 100) as u8;
    }

    pub(super) fn effective(self, force_opaque: bool) -> u8 {
        if force_opaque { 100 } else { self.percent }
    }
}

pub(super) fn wheel_steps(remainder: &mut i32, delta: i16) -> i32 {
    let total = *remainder + i32::from(delta);
    *remainder = total % 120;
    total / 120
}

pub(super) fn title(locale: Locale, percent: u8) -> String {
    let name = if locale == Locale::SimplifiedChinese {
        "截图贴图"
    } else {
        "Pinned screenshot"
    };
    format!("{name} · {percent}%")
}

pub(super) fn instructions(locale: Locale) -> &'static str {
    if locale == Locale::SimplifiedChinese {
        "滚轮缩放 · Ctrl+滚轮调透明度"
    } else {
        "Wheel to zoom · Ctrl+wheel to adjust opacity"
    }
}

pub(super) fn alpha(percent: u8) -> u8 {
    (u16::from(percent) * 255 + 50).div_euclid(100) as u8
}

pub(super) fn apply(hwnd: HWND, locale: Locale, percent: u8) -> windows::core::Result<()> {
    // SAFETY: Only the owned layered HWND is modified. The title is bounded local UI text.
    unsafe {
        SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha(percent), LWA_ALPHA)?;
        SetWindowTextW(hwnd, &HSTRING::from(title(locale, percent)))?;
        let _ = InvalidateRect(Some(hwnd), None, false);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::{
        Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetLayeredWindowAttributes, GetWindowTextW,
            LAYERED_WINDOW_ATTRIBUTES_FLAGS, WS_EX_LAYERED, WS_POPUP,
        },
        core::w,
    };

    #[test]
    fn wheel_accumulates_fractional_steps_and_forced_opaque_preserves_preference() {
        let mut opacity = Opacity::default();
        opacity.turn(-60);
        assert_eq!(opacity.effective(false), 100);
        opacity.turn(-300);
        assert_eq!(opacity.effective(false), 70);
        assert_eq!(opacity.effective(true), 100);
        assert_eq!(opacity.effective(false), 70);
        opacity.turn(i16::MIN);
        assert_eq!(opacity.effective(false), 30);
        assert_eq!(alpha(70), 179);
    }

    #[test]
    #[ignore = "requires a native Windows desktop with layered window support"]
    fn the_native_layered_window_applies_alpha_and_updates_its_caption() {
        // SAFETY: A hidden test-owned HWND with no capture source, destroyed before asserting.
        let (applied, observed, flags, title) = unsafe {
            let hwnd = CreateWindowExW(
                WS_EX_LAYERED,
                w!("STATIC"),
                w!("fixture"),
                WS_POPUP,
                0,
                0,
                40,
                40,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let applied = apply(hwnd, Locale::SimplifiedChinese, 70);
            let mut opacity = 0;
            let mut flags = LAYERED_WINDOW_ATTRIBUTES_FLAGS(0);
            let observed =
                GetLayeredWindowAttributes(hwnd, None, Some(&mut opacity), Some(&mut flags))
                    .map(|()| opacity);
            let mut title = [0; 32];
            let len = GetWindowTextW(hwnd, &mut title);
            let _ = DestroyWindow(hwnd);
            (
                applied,
                observed,
                flags,
                String::from_utf16_lossy(&title[..len.max(0) as usize]),
            )
        };
        assert!(applied.is_ok());
        assert_eq!(observed.unwrap(), 179);
        assert_eq!(flags, LWA_ALPHA);
        assert_eq!(title, "截图贴图 · 70%");
    }
}
