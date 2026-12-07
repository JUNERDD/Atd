use super::super::capture::texture::{Device, Pixels};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::Thread,
};
use windows::{
    Foundation::TypedEventHandler,
    Graphics::{
        Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession},
        DirectX::DirectXPixelFormat,
        SizeInt32,
    },
    Win32::Foundation::{E_ABORT, E_INVALIDARG, E_POINTER},
    core::{Error, IInspectable, Result},
};
const MAX_SOURCE_PIXELS: i64 = 32_000_000;
const EDGE_WIDTH: u32 = 1920;
const EDGE_HEIGHT: u32 = 1080;

pub(super) struct Selected {
    item: GraphicsCaptureItem,
    closed: Arc<AtomicBool>,
    close_token: i64,
    size: SizeInt32,
}

impl Selected {
    pub fn new(item: GraphicsCaptureItem, thread: &Thread) -> Result<Self> {
        let size = item.Size()?;
        if size.Width < 2
            || size.Height < 2
            || i64::from(size.Width) * i64::from(size.Height) > MAX_SOURCE_PIXELS
        {
            return Err(Error::from(E_INVALIDARG));
        }
        let closed = Arc::new(AtomicBool::new(false));
        let flag = closed.clone();
        let notify = thread.clone();
        let close_token = item.Closed(
            &TypedEventHandler::<GraphicsCaptureItem, IInspectable>::new(move |_, _| {
                flag.store(true, Ordering::Release);
                notify.unpark();
                Ok(())
            }),
        )?;
        Ok(Self {
            item,
            closed,
            close_token,
            size,
        })
    }

    pub fn dimensions(&self) -> (u32, u32) {
        encode_size(self.size.Width as u32, self.size.Height as u32)
    }

    pub fn open(&self, device: &Device, thread: &Thread) -> Result<Live> {
        if self.closed() || self.item.Size()? != self.size {
            return Err(Error::from(E_ABORT));
        }
        Live::new(&self.item, device, thread, self.size)
    }

    pub fn closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}

impl Drop for Selected {
    fn drop(&mut self) {
        let _ = self.item.RemoveClosed(self.close_token);
    }
}

pub(super) struct Live {
    session: GraphicsCaptureSession,
    pool: Direct3D11CaptureFramePool,
    frame_token: i64,
    size: SizeInt32,
}

impl Live {
    fn new(
        item: &GraphicsCaptureItem,
        device: &Device,
        thread: &Thread,
        size: SizeInt32,
    ) -> Result<Self> {
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &device.winrt,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )?;
        let session = pool.CreateCaptureSession(item)?;
        let notify = thread.clone();
        let frame_token = pool.FrameArrived(&TypedEventHandler::<
            Direct3D11CaptureFramePool,
            IInspectable,
        >::new(move |_, _| {
            notify.unpark();
            Ok(())
        }))?;
        let live = Self {
            session,
            pool,
            frame_token,
            size,
        };
        // Keep the system-owned capture border throughout a recording.
        live.session.StartCapture()?;
        Ok(live)
    }

    pub fn read(&self, device: &Device) -> Result<Option<Pixels>> {
        let frame = match self.pool.TryGetNextFrame() {
            Ok(frame) => frame,
            Err(error) if error.code() == E_POINTER => return Ok(None),
            Err(error) => return Err(error),
        };
        let result = (|| {
            if frame.ContentSize()? != self.size {
                return Err(Error::from(E_ABORT));
            }
            device
                .read(
                    &frame.Surface()?,
                    self.size.Width as u32,
                    self.size.Height as u32,
                )
                .map(Some)
        })();
        let _ = frame.Close();
        result
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        let _ = self.pool.RemoveFrameArrived(self.frame_token);
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

pub(super) fn fit(pixels: Pixels, width: u32, height: u32) -> Vec<u8> {
    if pixels.width == width && pixels.height == height {
        return pixels.bgra;
    }
    let mut output = Vec::with_capacity((width * height * 4) as usize);
    for row in 0..height {
        let y = row * pixels.height / height;
        for column in 0..width {
            let x = column * pixels.width / width;
            let at = ((y * pixels.width + x) * 4) as usize;
            output.extend_from_slice(&pixels.bgra[at..at + 4]);
        }
    }
    output
}

fn encode_size(source_width: u32, source_height: u32) -> (u32, u32) {
    let width = source_width.min(EDGE_WIDTH);
    let height = source_height.min(EDGE_HEIGHT);
    let width_from_height =
        (u64::from(source_width) * u64::from(height) / u64::from(source_height)) as u32;
    let height_from_width =
        (u64::from(source_height) * u64::from(width) / u64::from(source_width)) as u32;
    (
        (width.min(width_from_height) & !1).max(2),
        (height.min(height_from_width) & !1).max(2),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encoder_dimensions_fit_portrait_landscape_and_odd_sources() {
        assert_eq!(encode_size(3840, 2160), (1920, 1080));
        assert_eq!(encode_size(2160, 3840), (606, 1080));
        assert_eq!(encode_size(1921, 1081), (1918, 1080));
        assert_eq!(encode_size(129, 101), (128, 100));
    }
}
