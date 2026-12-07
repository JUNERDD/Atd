use windows::{
    Win32::{
        Foundation::HWND,
        Graphics::Direct2D::{Common::D2D_SIZE_U, *},
    },
    core::Result,
};

#[derive(Debug, Default)]
pub(crate) struct HwndRenderTarget {
    target: Option<ID2D1HwndRenderTarget>,
}

impl HwndRenderTarget {
    /// Lazily creates a 96-DPI single-threaded `ID2D1HwndRenderTarget` for `hwnd` and resizes it
    /// whenever the requested physical pixel size changes.
    ///
    /// # Safety
    /// `hwnd` must be a live window owned by the current STA for the lifetime of the target.
    pub(crate) unsafe fn ensure(
        &mut self,
        hwnd: HWND,
        width: i32,
        height: i32,
    ) -> Result<&ID2D1HwndRenderTarget> {
        let size = D2D_SIZE_U {
            width: width.max(1) as u32,
            height: height.max(1) as u32,
        };
        // SAFETY: Caller guarantees `hwnd` is a live STA-owned window.
        unsafe {
            if self.target.is_none() {
                let factory: ID2D1Factory =
                    D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
                let props = D2D1_RENDER_TARGET_PROPERTIES {
                    dpiX: 96.0,
                    dpiY: 96.0,
                    ..Default::default()
                };
                let hwnd_props = D2D1_HWND_RENDER_TARGET_PROPERTIES {
                    hwnd,
                    pixelSize: size,
                    presentOptions: D2D1_PRESENT_OPTIONS_NONE,
                };
                self.target = Some(factory.CreateHwndRenderTarget(&props, &hwnd_props)?);
            }
            let target = self.target.as_ref().expect("Direct2D target");
            if target.GetPixelSize() != size {
                target.Resize(&size)?;
            }
            Ok(target)
        }
    }

    pub(crate) fn reset(&mut self) {
        self.target.take();
    }
}
