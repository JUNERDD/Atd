use super::super::imaging;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use windows::{
    Graphics::{
        Capture::*,
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Win32::{
        Foundation::{E_FAIL, E_INVALIDARG, HMODULE},
        Graphics::{Direct3D::D3D_DRIVER_TYPE_HARDWARE, Direct3D11::*, Dxgi::IDXGIDevice},
        System::WinRT::Direct3D11::*,
    },
    core::{Error, Interface, Result},
};
pub(super) struct Source {
    item: GraphicsCaptureItem,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    direct: IDirect3DDevice,
    size: SizeInt32,
    closed: Arc<AtomicBool>,
    token: i64,
    pub label: String,
    pub sequence: u64,
    captured_qpc: i64,
    pub frame: Option<(u32, u32, Vec<u8>, String)>,
}
fn check_size(size: SizeInt32) -> Result<()> {
    if size.Width < 1 || size.Height < 1 || size.Width as i64 * size.Height as i64 > 33_554_432 {
        return Err(E_INVALIDARG.into());
    }
    Ok(())
}
impl Source {
    pub fn new(item: GraphicsCaptureItem) -> Result<Self> {
        let size = item.Size()?;
        check_size(size)?;
        let label = item
            .DisplayName()?
            .to_string()
            .chars()
            .take(120)
            .collect::<String>();
        if label.is_empty() {
            return Err(E_INVALIDARG.into());
        }
        let (mut device, mut context) = (None, None);
        // SAFETY: create a private device and context for this one system-selected source.
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?
        };
        let device = device.ok_or(E_FAIL)?;
        let context = context.ok_or(E_FAIL)?;
        let dxgi: IDXGIDevice = device.cast()?;
        // SAFETY: dxgi is the live interface of the selected D3D device.
        let direct: IDirect3DDevice =
            unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi)? }.cast()?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &direct,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )?;
        let session = pool.CreateCaptureSession(&item)?;
        let closed = Arc::new(AtomicBool::new(false));
        let signal = closed.clone();
        let token = item.Closed(&windows::Foundation::TypedEventHandler::new(move |_, _| {
            signal.store(true, Ordering::Release);
            Ok(())
        }))?;
        let source = Self {
            item,
            session,
            pool,
            device,
            context,
            direct,
            size,
            label,
            closed,
            token,
            sequence: 0,
            captured_qpc: 0,
            frame: None,
        };
        // Keep the system border and the user's capture policy unchanged.
        source.session.StartCapture()?;
        Ok(source)
    }
    pub fn closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
    pub fn update(&mut self, since: i64) -> Result<bool> {
        if self.captured_qpc <= since {
            self.frame = None;
        }
        if self.closed() {
            self.frame = None;
            return Err(E_FAIL.into());
        }
        let frame = match self.pool.TryGetNextFrame() {
            Ok(f) => f,
            Err(e) if e.code() == windows::Win32::Foundation::E_POINTER => return Ok(false),
            Err(e) => return Err(e),
        };
        let ticks = frame.SystemRelativeTime()?.Duration;
        let Some(captured_at) = super::capture_epoch::captured_at(ticks, since)? else {
            frame.Close()?;
            return Ok(false);
        };
        let size = frame.ContentSize()?;
        check_size(size)?;
        if size.Width != self.size.Width || size.Height != self.size.Height {
            frame.Close()?;
            self.frame = None;
            self.pool.Recreate(
                &self.direct,
                DirectXPixelFormat::B8G8R8A8UIntNormalized,
                2,
                size,
            )?;
            self.size = size;
            return Ok(false);
        }
        let surface = frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?;
        // SAFETY: we read only the selected content rectangle. RowPitch bounds every row. Unmap
        // precedes JPEG encoding and the frame remains live until the GPU copy is complete.
        let pixels = unsafe {
            let texture: ID3D11Texture2D = surface.GetInterface()?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            texture.GetDesc(&mut desc);
            let (w, h) = (size.Width as u32, size.Height as u32);
            if desc.Width < w || desc.Height < h {
                return Err(E_INVALIDARG.into());
            }
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            desc.BindFlags = 0;
            desc.MiscFlags = 0;
            let mut staging = None;
            self.device
                .CreateTexture2D(&desc, None, Some(&mut staging))?;
            let staging = staging.ok_or(E_FAIL)?;
            self.context.CopyResource(&staging, &texture);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            self.context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            let data = if map.pData.is_null() || map.RowPitch < w * 4 {
                Err(Error::from(E_FAIL))
            } else {
                let mut data = Vec::with_capacity((w * h * 4) as usize);
                for row in 0..h {
                    let start = map
                        .pData
                        .cast::<u8>()
                        .add(row as usize * map.RowPitch as usize);
                    data.extend_from_slice(std::slice::from_raw_parts(start, w as usize * 4));
                }
                Ok(data)
            };
            self.context.Unmap(&staging, 0);
            data?
        };
        frame.Close()?;
        let (w, h) = (size.Width as u32, size.Height as u32);
        if pixels
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| p[..3] == [0, 0, 0])
        {
            self.frame = None;
            return Ok(false);
        }
        let bytes = imaging::jpeg(w, h, &pixels)?;
        let (w, h) = imaging::scaled(w, h, 1280);
        self.sequence += 1;
        self.captured_qpc = ticks;
        self.frame = Some((w, h, bytes, captured_at));
        Ok(true)
    }
}
impl Drop for Source {
    fn drop(&mut self) {
        let _ = self.item.RemoveClosed(self.token);
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}
