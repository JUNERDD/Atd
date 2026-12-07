use super::windows::{Surface, Window};
use windows::Win32::Foundation::{COLORREF, RECT};
use windows::Win32::Graphics::Gdi::*;

pub fn paint(window: &Window) {
    let hwnd = window.hwnd.get();
    let mut update = PAINTSTRUCT::default();
    // SAFETY: The paint scope pairs BeginPaint/EndPaint and releases only its owned brush.
    unsafe {
        let context = BeginPaint(hwnd, &mut update);
        let brush = CreateSolidBrush(window.fill.get());
        if !context.is_invalid() && !brush.is_invalid() {
            FillRect(context, &update.rcPaint, brush);
            if !window.chrome_ready.get() && window.surface != Surface::Onboarding {
                let mut bounds = RECT::default();
                if windows::Win32::UI::WindowsAndMessaging::GetClientRect(hwnd, &mut bounds).is_ok()
                {
                    let mut label: Vec<u16> = window.loading_label.get().encode_utf16().collect();
                    let _ = SetBkMode(context, TRANSPARENT);
                    let dark = window.fill.get().0 <= 0x202020 && window.fill.get().0 != 0;
                    let _ = SetTextColor(context, COLORREF(if dark { 0xeeeeee } else { 0x505050 }));
                    let _ = DrawTextW(
                        context,
                        &mut label,
                        &mut bounds,
                        DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
                    );
                }
            }
        }
        if !brush.is_invalid() {
            let _ = DeleteObject(brush.into());
        }
        let _ = EndPaint(hwnd, &update);
    }
}
