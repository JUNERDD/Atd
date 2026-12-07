mod jpeg;
mod print_window;
mod wgc;

use crate::{guard::Operation, uia::Uia};
use ai_win_driver_kit::{DriverCaptureResult, DriverFailure, DriverRefusalCode as Code};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{GetWindowDisplayAffinity, WDA_NONE},
};

pub(super) const MAX_PIXELS: usize = 24_000_000;

pub(super) struct Pixels {
    bgra: Vec<u8>,
    width: usize,
    height: usize,
}

pub(crate) fn window(
    uia: &Uia,
    operation: &Operation<'_>,
    maximum: Option<i64>,
) -> Result<DriverCaptureResult, DriverFailure> {
    let hwnd = operation.target.hwnd;
    uia.visible_desktop(operation)?;
    let use_wgc = wgc::border_control_present()?;
    can_capture(uia, hwnd, use_wgc)?;
    operation.check()?;
    let pixels = match use_wgc {
        true => wgc::window(operation)?,
        false => print_window::window(operation)?,
    };
    operation.check()?;
    can_capture(uia, hwnd, use_wgc)?;
    let frame = encode(&pixels, maximum.unwrap_or(1280).clamp(128, 1600) as usize)?;
    operation.check()?;
    Ok(frame)
}

fn can_capture(uia: &Uia, hwnd: HWND, use_wgc: bool) -> Result<(), DriverFailure> {
    let mut affinity = 0;
    // SAFETY: Read configuration of the granted HWND. Windows only guarantees this query for
    // composited layered windows. WGC itself enforces capture protection, whereas PrintWindow
    // needs affirmative evidence that the display affinity permits capture.
    let affinity_known = unsafe { GetWindowDisplayAffinity(hwnd, &mut affinity).is_ok() };
    if !affinity_known && !use_wgc {
        return Err(unavailable(
            "Windows could not verify the selected window capture affinity",
        ));
    }
    if affinity != WDA_NONE.0 {
        return Err(DriverFailure::new(
            Code::SecureInput,
            "The granted window is protected against capture",
        ));
    }
    uia.require_clear_capture(hwnd)
}

pub(super) fn dimensions(width: i32, height: i32) -> Result<(usize, usize), DriverFailure> {
    if width <= 0
        || height <= 0
        || width > 8192
        || height > 8192
        || width as usize * height as usize > MAX_PIXELS
    {
        return Err(unavailable("The window size exceeds capture limits"));
    }
    Ok((width as usize, height as usize))
}

fn encode(pixels: &Pixels, maximum: usize) -> Result<DriverCaptureResult, DriverFailure> {
    let Pixels {
        bgra,
        width,
        height,
    } = pixels;
    let source_edge = (*width).max(*height);
    let target = source_edge.min(maximum);
    let target_width = (width * target / source_edge).max(1);
    let target_height = (height * target / source_edge).max(1);
    let mut bgr = Vec::with_capacity(target_width * target_height * 3);
    for y in 0..target_height {
        for x in 0..target_width {
            let source = ((y * height / target_height) * width + x * width / target_width) * 4;
            bgr.extend_from_slice(&bgra[source..source + 3]);
        }
    }
    if bgr.iter().all(|value| *value == 0) {
        return Err(unavailable("Windows returned an empty or protected frame"));
    }
    let encoded = jpeg::encode(target_width as u32, target_height as u32, &bgr)
        .map_err(|_| unavailable("Windows JPEG encoding failed"))?;
    Ok(DriverCaptureResult {
        jpeg_base64: STANDARD.encode(encoded),
        pixel_width: target_width as u32,
        pixel_height: target_height as u32,
        scale_factor: target_width as f64 / *width as f64,
    })
}

pub(super) fn unavailable(message: &'static str) -> DriverFailure {
    DriverFailure::new(Code::CapabilityUnavailable, message)
}
