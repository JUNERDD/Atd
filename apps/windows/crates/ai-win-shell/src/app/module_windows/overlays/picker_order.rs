use super::*;
use ai_win_core::capabilities::surfaces::RendererSurface::Panel;
use windows::Win32::Foundation::HWND;

pub(crate) struct PickerOrder {
    window: ModuleWindows,
    instance: u64,
    hwnd: HWND,
    lowered: bool,
}

impl ModuleWindows {
    pub(crate) fn picker_order(&self, token: DocumentToken) -> Result<PickerOrder, String> {
        if self.role != SurfaceRole::Surfaces || self.document(Panel) != Some(token) {
            return Err("The capture owner changed.".into());
        }
        let owner = self.owner(Panel)?;
        // SAFETY: Only the current instance of the Panel can be lowered.
        let lowered =
            unsafe { GetWindowLongPtrW(owner.hwnd, GWL_EXSTYLE) } as u32 & WS_EX_TOPMOST.0 != 0;
        if lowered {
            order(owner.hwnd, HWND_NOTOPMOST)?;
        }
        Ok(PickerOrder {
            window: self.clone(),
            instance: owner.instance,
            hwnd: owner.hwnd,
            lowered,
        })
    }
}
impl Drop for PickerOrder {
    fn drop(&mut self) {
        if self.lowered
            && self
                .window
                .owner(Panel)
                .is_ok_and(|current| current.instance == self.instance && current.hwnd == self.hwnd)
            && self
                .window
                .app()
                .is_ok_and(|app| app.prefs.borrow().pinned())
        {
            let _ = order(self.hwnd, HWND_TOPMOST);
        }
    }
}

fn order(hwnd: HWND, relative: HWND) -> Result<(), String> {
    // SAFETY: Both callers verify this app-owned HWND. Only its Z order changes.
    unsafe {
        SetWindowPos(
            hwnd,
            Some(relative),
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
        )
    }
    .map_err(|e| e.to_string())
}
