use super::texture::{Device, Pixels};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use windows::{
    Foundation::{Metadata::ApiInformation, TypedEventHandler},
    Graphics::{Capture::*, DirectX::DirectXPixelFormat, SizeInt32},
    Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus,
    Win32::Foundation::{E_ABORT, E_INVALIDARG, E_POINTER},
    core::{Error, HSTRING, IInspectable, Result},
};
use windows_future::IAsyncOperation;

/// The user has already chosen this one item in GraphicsCapturePicker. A missing capability
/// or any denial keeps WGC's visible border on that same item.
pub(super) fn border_choice() -> Option<IAsyncOperation<AppCapabilityAccessStatus>> {
    ApiInformation::IsPropertyPresent(
        &HSTRING::from("Windows.Graphics.Capture.GraphicsCaptureSession"),
        &HSTRING::from("IsBorderRequired"),
    )
    .ok()
    .filter(|p| *p)?;
    GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless).ok()
}

pub(super) struct Freeze {
    item: GraphicsCaptureItem,
    size: SizeInt32,
    device: Device,
    session: GraphicsCaptureSession,
    pool: Direct3D11CaptureFramePool,
    closed: Arc<AtomicBool>,
    token: i64,
}
impl Freeze {
    pub fn start(
        item: GraphicsCaptureItem,
        permission: Option<AppCapabilityAccessStatus>,
    ) -> Result<Self> {
        let size = item.Size()?;
        if size.Width <= 0
            || size.Height <= 0
            || i64::from(size.Width) * i64::from(size.Height) > 32_000_000
        {
            return Err(Error::from(E_INVALIDARG));
        }
        let device = Device::new()?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &device.winrt,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            1,
            size,
        )?;
        let session = pool.CreateCaptureSession(&item)?;
        if permission == Some(AppCapabilityAccessStatus::Allowed) {
            let _ = session.SetIsBorderRequired(false);
        }
        let closed = Arc::new(AtomicBool::new(false));
        let signal = closed.clone();
        let token = item.Closed(
            &TypedEventHandler::<GraphicsCaptureItem, IInspectable>::new(move |_, _| {
                signal.store(true, Ordering::Release);
                Ok(())
            }),
        )?;
        let result = Self {
            item,
            size,
            device,
            session,
            pool,
            closed,
            token,
        };
        result.session.StartCapture()?;
        Ok(result)
    }
    pub fn frame(&self) -> Result<Option<Pixels>> {
        if self.closed.load(Ordering::Acquire) || self.item.Size()? != self.size {
            return Err(Error::from(E_ABORT));
        }
        let frame = match self.pool.TryGetNextFrame() {
            Ok(frame) => frame,
            Err(e) if e.code() == E_POINTER => return Ok(None),
            Err(e) => return Err(e),
        };
        let result = (|| {
            if frame.ContentSize()? != self.size {
                return Err(Error::from(E_ABORT));
            }
            let pixels = self.device.read(
                &frame.Surface()?,
                self.size.Width as u32,
                self.size.Height as u32,
            )?;
            if self.closed.load(Ordering::Acquire) {
                return Err(Error::from(E_ABORT));
            }
            Ok(Some(pixels))
        })();
        let _ = frame.Close();
        result
    }
}
impl Drop for Freeze {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.item.RemoveClosed(self.token);
        let _ = self.pool.Close();
    }
}
