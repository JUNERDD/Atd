use std::mem::size_of;
use windows::{
    Win32::{
        Foundation::HWND,
        Graphics::Gdi::{
            BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateBitmap, CreateDIBSection, DIB_RGB_COLORS,
            DeleteObject,
        },
        System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW},
        UI::{
            HiDpi::{GetDpiForSystem, GetDpiForWindow, GetSystemMetricsForDpi},
            WindowsAndMessaging::{
                CreateIconIndirect, DestroyIcon, FindWindowW, HICON, ICONINFO, SM_CXSMICON,
            },
        },
    },
    core::{PCWSTR, w},
};

use super::model::{Status, Symbol};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Appearance {
    size: u32,
    light: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mark {
    Main(Status),
    Plugin(Symbol),
}

pub(super) struct Icon(pub(super) HICON);

impl Drop for Icon {
    fn drop(&mut self) {
        // SAFETY: This HICON was created by CreateIconIndirect and is owned by this instance.
        let _ = unsafe { DestroyIcon(self.0) };
    }
}

impl Appearance {
    pub(super) fn read() -> Self {
        // SAFETY: Class lookup does not install a hook or contact another process's window proc.
        let taskbar =
            unsafe { FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) }.unwrap_or_default();
        let dpi = taskbar_dpi(taskbar);
        // SAFETY: SM_CXSMICON is the system small-icon metric.
        let size = unsafe { GetSystemMetricsForDpi(SM_CXSMICON, dpi) }.clamp(16, 96) as u32;
        Self {
            size,
            light: light_theme(),
        }
    }
}

fn taskbar_dpi(taskbar: HWND) -> u32 {
    let dpi = if taskbar.is_invalid() {
        0
    } else {
        // SAFETY: This API accepts a taskbar HWND and returns zero if it was destroyed.
        unsafe { GetDpiForWindow(taskbar) }
    };
    if dpi == 0 {
        // SAFETY: GetDpiForSystem only reads the current system scale.
        unsafe { GetDpiForSystem() }.max(96)
    } else {
        dpi
    }
}

fn light_theme() -> bool {
    let mut mode = 0u32;
    let mut count = size_of::<u32>() as u32;
    // SAFETY: Static names are UTF-16 and the target buffer holds one DWORD.
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
            w!("SystemUsesLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut mode as *mut u32).cast()),
            Some(&mut count),
        )
    };
    result.is_ok() && mode != 0
}

impl Icon {
    pub(super) fn draw(mark: Mark, appearance: Appearance) -> windows::core::Result<Self> {
        let size = appearance.size as usize;
        let tone = if appearance.light { 24u8 } else { 245 };
        let pixels: Vec<_> = (0..size * size)
            .flat_map(|index| {
                let alpha = alpha(mark, index % size, index / size, size);
                let shade = (u16::from(tone) * u16::from(alpha) / 255) as u8;
                [shade, shade, shade, alpha]
            })
            .collect();
        // SAFETY: Both dimensional values are bounded at 96, and a top-down BGRA DIB exactly
        // covers the pixel source. CreateIconIndirect copies the mask and color bitmaps.
        unsafe {
            let mut bits = std::ptr::null_mut();
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: size as i32,
                    biHeight: -(size as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let color = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
            std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits.cast(), pixels.len());
            let stride = (size.div_ceil(16)) * 2;
            let mask_bits = vec![0u8; stride * size];
            let mask = CreateBitmap(
                size as i32,
                size as i32,
                1,
                1,
                Some(mask_bits.as_ptr().cast()),
            );
            let icon = if mask.is_invalid() {
                Err(windows::core::Error::from_thread())
            } else {
                let created = CreateIconIndirect(&ICONINFO {
                    fIcon: true.into(),
                    hbmMask: mask,
                    hbmColor: color,
                    ..Default::default()
                });
                let _ = DeleteObject(mask.into());
                created.map(Self)
            };
            let _ = DeleteObject(color.into());
            icon
        }
    }
}

fn alpha(mark: Mark, x: usize, y: usize, size: usize) -> u8 {
    let mut total = 0u16;
    for sy in [0.125, 0.375, 0.625, 0.875] {
        for sx in [0.125, 0.375, 0.625, 0.875] {
            let tx = (x as f32 + sx) * 16.0 / size as f32;
            let ty = (y as f32 + sy) * 16.0 / size as f32;
            total += u16::from(match mark {
                Mark::Main(status) => main_alpha(status, tx, ty),
                Mark::Plugin(symbol) => plugin_alpha(symbol, tx, ty),
            });
        }
    }
    (total / 16) as u8
}

fn main_alpha(status: Status, x: f32, y: f32) -> u8 {
    if matches!(status, Status::Running | Status::Attention) {
        let d = distance(x, y, 13.0, 3.0);
        if d <= 2.55 {
            let drawn = d <= 1.95 && (status == Status::Attention || d >= 1.05);
            return if drawn { 255 } else { 0 };
        }
    }
    // Canonical symbol.svg paths with their 84-unit view box fitted to the taskbar size.
    let shifted = |x: f32, y: f32| {
        distance(x, y, 4.5, 4.5) <= 3.5 || ((4.5..=8.0).contains(&x) && (4.5..=8.0).contains(&y))
    };
    if shifted(x, y) || shifted(16.0 - x, 16.0 - y) {
        if status == Status::Unavailable {
            120
        } else {
            255
        }
    } else if cfg!(debug_assertions) && distance(x, y, 12.55, 3.1) <= 1.25 {
        180
    } else {
        0
    }
}

fn distance(x: f32, y: f32, cx: f32, cy: f32) -> f32 {
    (x - cx).hypot(y - cy)
}

fn plugin_alpha(symbol: Symbol, x: f32, y: f32) -> u8 {
    let row = (y.floor() as usize).saturating_sub(2);
    let column = (x.floor() as usize).saturating_sub(2);
    if !(2.0..14.0).contains(&x) || !(2.0..14.0).contains(&y) {
        return 0;
    }
    let rows: [u16; 12] = match symbol {
        Symbol::Plugin => [
            0x060, 0x060, 0x168, 0x3fc, 0x204, 0x204, 0x204, 0x3fc, 0x0f0, 0x060, 0x060, 0x0c0,
        ],
        Symbol::Bolt => [
            0x040, 0x060, 0x0e0, 0x1c0, 0x380, 0x7f8, 0x1fe, 0x01c, 0x038, 0x070, 0x060, 0x020,
        ],
        Symbol::Clock => [
            0x0f0, 0x30c, 0x402, 0x861, 0x861, 0x861, 0x879, 0x819, 0x801, 0x402, 0x30c, 0x0f0,
        ],
        Symbol::Gear => [
            0x060, 0x264, 0x3fc, 0x1f8, 0x38c, 0x706, 0x706, 0x38c, 0x1f8, 0x3fc, 0x264, 0x060,
        ],
        Symbol::Bell => [
            0x060, 0x0f0, 0x198, 0x30c, 0x30c, 0x30c, 0x204, 0x606, 0x7fe, 0x000, 0x0f0, 0x060,
        ],
        Symbol::Message => [
            0x000, 0x3fc, 0x402, 0x801, 0x801, 0x801, 0x801, 0x803, 0x7fe, 0x600, 0x400, 0x000,
        ],
        Symbol::Check => [
            0x000, 0x000, 0x004, 0x00e, 0x01c, 0x038, 0x270, 0x7e0, 0x3c0, 0x180, 0x000, 0x000,
        ],
        Symbol::Warning => [
            0x060, 0x0f0, 0x198, 0x198, 0x30c, 0x36c, 0x66c, 0x606, 0xc63, 0xc03, 0xfff, 0x000,
        ],
    };
    if rows[row] & (1 << (11 - column)) != 0 {
        255
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_creates_owned_tray_icons_at_each_supported_scale() {
        for size in [16, 20, 24, 32, 48, 64, 96] {
            for light in [true, false] {
                let appearance = Appearance { size, light };
                for status in [
                    Status::Idle,
                    Status::Running,
                    Status::Attention,
                    Status::Unavailable,
                ] {
                    assert!(Icon::draw(Mark::Main(status), appearance).is_ok());
                }
                assert!(Icon::draw(Mark::Plugin(Symbol::Plugin), appearance).is_ok());
            }
        }
    }
}
