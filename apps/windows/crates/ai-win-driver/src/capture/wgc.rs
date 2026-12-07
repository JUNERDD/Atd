use super::{Pixels, dimensions, unavailable};
use crate::guard::Operation;
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code};
use std::{
    thread,
    time::{Duration, Instant},
};
use windows::{
    Foundation::Metadata::ApiInformation,
    Graphics::{
        Capture::{
            Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureAccess,
            GraphicsCaptureAccessKind, GraphicsCaptureItem, GraphicsCaptureSession,
        },
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
    },
    Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus,
    Win32::{
        Foundation::{E_ACCESSDENIED, E_POINTER, ERROR_INSUFFICIENT_BUFFER, HMODULE},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::*,
            Dxgi::{Common::DXGI_FORMAT_B8G8R8A8_UNORM, IDXGIDevice},
        },
        Storage::Packaging::Appx::GetCurrentPackageFullName,
        System::WinRT::{
            Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess},
            Graphics::Capture::IGraphicsCaptureItemInterop,
        },
    },
    core::{HSTRING, Interface, factory},
};
use windows_future::AsyncStatus;

type Result<T> = std::result::Result<T, DriverFailure>;

fn border_control_present() -> Result<bool> {
    ApiInformation::IsPropertyPresent(
        &HSTRING::from("Windows.Graphics.Capture.GraphicsCaptureSession"),
        &HSTRING::from("IsBorderRequired"),
    )
    .map_err(|_| unavailable("Windows capture metadata could not be determined"))
}

pub(super) fn programmatic_access_present() -> Result<bool> {
    ApiInformation::IsMethodPresent(
        &HSTRING::from("Windows.Graphics.Capture.GraphicsCaptureAccess"),
        &HSTRING::from("RequestAccessAsync"),
    )
    .map_err(access_failure)
}

pub(super) fn window(operation: &Operation<'_>) -> Result<Pixels> {
    consent(operation)?;
    operation.check()?;
    let (device, context, runtime) = graphics_device()?;
    let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
        .map_err(|_| unavailable("Windows Graphics Capture is unavailable"))?;
    // SAFETY: Grant and interactive session are current. The public interop creates a capture
    // item bound exclusively to the validated selected HWND, keeping system indicators enabled.
    let item: GraphicsCaptureItem =
        unsafe { interop.CreateForWindow(operation.target.hwnd) }.map_err(access_failure)?;
    let size = item
        .Size()
        .map_err(|_| unavailable("Window capture size is unavailable"))?;
    dimensions(size.Width, size.Height)?;
    let pool = Pool(
        Direct3D11CaptureFramePool::CreateFreeThreaded(
            &runtime,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            1,
            size,
        )
        .map_err(|_| unavailable("Could not create the window frame pool"))?,
    );
    let session = Session(
        pool.0
            .CreateCaptureSession(&item)
            .map_err(|_| unavailable("Could not create the window capture session"))?,
    );
    if border_control_present()? {
        session
            .0
            .SetIsBorderRequired(true)
            .map_err(access_failure)?;
    }
    session
        .0
        .SetIsCursorCaptureEnabled(false)
        .map_err(|_| unavailable("Could not configure the captured window cursor policy"))?;

    operation.check()?;
    session.0.StartCapture().map_err(access_failure)?;
    let stop_at = operation
        .deadline
        .min(Instant::now() + Duration::from_secs(2));
    loop {
        operation.check()?;
        if Instant::now() >= stop_at {
            return Err(unavailable("Windows did not produce a window frame"));
        }
        match pool.0.TryGetNextFrame() {
            Ok(frame) => {
                let frame = Frame(frame);
                let pixels = read_frame(&frame.0, &device, &context)?;
                operation.check()?;
                return Ok(pixels);
            }
            // TryGetNextFrame returns a null IInspectable while its queue is empty.
            Err(error) if error.code() == E_POINTER => thread::sleep(Duration::from_millis(12)),
            Err(_) => return Err(unavailable("The Windows capture session ended")),
        }
    }
}

fn consent(operation: &Operation<'_>) -> Result<()> {
    if !GraphicsCaptureSession::IsSupported().map_err(access_failure)? {
        return Err(unavailable(
            "Windows programmatic capture is unsupported in this session",
        ));
    }
    // SAFETY: A null probe output only queries whether this process has package identity.
    if unsafe { GetCurrentPackageFullName(&mut 0, None) } != ERROR_INSUFFICIENT_BUFFER {
        return Err(unavailable(
            "Windows window capture requires Atd's packaged capture capability",
        ));
    }
    let access = GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Programmatic)
        .map_err(access_failure)?;
    let decision = loop {
        if let Err(error) = operation.check() {
            let _ = access.Cancel();
            break Err(error);
        }
        match access.Status() {
            Ok(AsyncStatus::Started) => thread::sleep(Duration::from_millis(15)),
            Ok(AsyncStatus::Completed | AsyncStatus::Error) => {
                break access
                    .GetResults()
                    .map_err(access_failure)
                    .and_then(decision);
            }
            _ => {
                break Err(unavailable(
                    "Windows programmatic capture access did not complete",
                ));
            }
        }
    };
    let _ = access.Close();
    decision
}

fn decision(status: AppCapabilityAccessStatus) -> Result<()> {
    if status == AppCapabilityAccessStatus::Allowed {
        return Ok(());
    }
    if status == AppCapabilityAccessStatus::DeniedByUser
        || status == AppCapabilityAccessStatus::DeniedBySystem
    {
        return Err(denied());
    }
    if status == AppCapabilityAccessStatus::NotDeclaredByApp {
        return Err(unavailable(
            "Atd's package does not declare programmatic capture",
        ));
    }
    Err(unavailable(
        "Windows did not grant programmatic capture access",
    ))
}

fn access_failure(error: windows::core::Error) -> DriverFailure {
    if error.code() == E_ACCESSDENIED {
        denied()
    } else {
        unavailable("Windows programmatic capture access is unavailable")
    }
}

fn denied() -> DriverFailure {
    DriverFailure::new(
        Code::SecureInput,
        "Windows programmatic capture access was denied",
    )
}

fn graphics_device() -> Result<(ID3D11Device, ID3D11DeviceContext, IDirect3DDevice)> {
    let unavailable = || unavailable("Windows could not create the capture graphics device");
    let (mut device, mut context) = (None, None);
    // SAFETY: Local output slots receive owned COM references from the D3D device factory.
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
        )
        .map_err(|_| unavailable())?;
        let device = device.ok_or_else(unavailable)?;
        let context = context.ok_or_else(unavailable)?;
        let dxgi: IDXGIDevice = device.cast().map_err(|_| unavailable())?;
        let runtime = CreateDirect3D11DeviceFromDXGIDevice(&dxgi)
            .and_then(|object| object.cast())
            .map_err(|_| unavailable())?;
        Ok((device, context, runtime))
    }
}

fn read_frame(
    frame: &Direct3D11CaptureFrame,
    device: &ID3D11Device,
    context: &ID3D11DeviceContext,
) -> Result<Pixels> {
    let unavailable = || unavailable("The selected window frame could not be read");
    let content_size = frame.ContentSize().map_err(|_| unavailable())?;
    let (width, height) = dimensions(content_size.Width, content_size.Height)?;
    let surface: IDirect3DDxgiInterfaceAccess = frame
        .Surface()
        .and_then(|surface| surface.cast())
        .map_err(|_| unavailable())?;
    // SAFETY: The frame and its GPU texture stay live throughout the staging operation. The
    // format/geometry are validated before mapping the staging copy into bounded CPU memory.
    unsafe {
        let texture: ID3D11Texture2D = surface.GetInterface().map_err(|_| unavailable())?;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        texture.GetDesc(&mut desc);
        if desc.Width as usize != width
            || desc.Height as usize != height
            || desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM
            || desc.ArraySize != 1
            || desc.MipLevels != 1
            || desc.SampleDesc.Count != 1
        {
            return Err(unavailable());
        }
        desc.Usage = D3D11_USAGE_STAGING;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        desc.BindFlags = 0;
        desc.MiscFlags = 0;
        let mut staging = None;
        device
            .CreateTexture2D(&desc, None, Some(&mut staging))
            .map_err(|_| unavailable())?;
        let staging = staging.ok_or_else(unavailable)?;
        context.CopyResource(&staging, &texture);
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        context
            .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
            .map_err(|_| unavailable())?;
        let mut bgra = Vec::with_capacity(width * height * 4);
        let stride = mapped.RowPitch as usize;
        let valid = !mapped.pData.is_null() && stride >= width * 4;
        if valid {
            for y in 0..height {
                let row = mapped.pData.cast::<u8>().add(y * stride);
                bgra.extend_from_slice(std::slice::from_raw_parts(row, width * 4));
            }
        }
        context.Unmap(&staging, 0);
        if valid && bgra.as_chunks::<4>().0.iter().any(|pixel| pixel[3] != 0) {
            Ok(Pixels {
                bgra,
                width,
                height,
            })
        } else {
            Err(unavailable())
        }
    }
}

struct Session(GraphicsCaptureSession);
impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.0.Close();
    }
}

struct Pool(Direct3D11CaptureFramePool);
impl Drop for Pool {
    fn drop(&mut self) {
        let _ = self.0.Close();
    }
}

struct Frame(Direct3D11CaptureFrame);
impl Drop for Frame {
    fn drop(&mut self) {
        let _ = self.0.Close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_permission_distinguishes_denial_from_a_missing_declaration() {
        assert!(decision(AppCapabilityAccessStatus::Allowed).is_ok());
        for status in [
            AppCapabilityAccessStatus::DeniedByUser,
            AppCapabilityAccessStatus::DeniedBySystem,
        ] {
            let error = decision(status).unwrap_err();
            assert_eq!(error.code, Code::SecureInput);
        }
        for status in [
            AppCapabilityAccessStatus::NotDeclaredByApp,
            AppCapabilityAccessStatus::UserPromptRequired,
        ] {
            let error = decision(status).unwrap_err();
            assert_eq!(error.code, Code::CapabilityUnavailable);
        }
        let explicit = access_failure(windows::core::Error::from_hresult(E_ACCESSDENIED));
        assert_eq!(explicit.code, Code::SecureInput);
    }
}
