use std::{os::windows::ffi::OsStrExt, path::Path};
use windows::{
    Win32::{
        Foundation::{E_FAIL, E_INVALIDARG, GENERIC_READ, GENERIC_WRITE},
        Graphics::Imaging::{
            CLSID_WICImagingFactory, GUID_ContainerFormatPng, IWICImagingFactory,
            WICBitmapEncoderNoCache, WICDecodeMetadataCacheOnDemand,
        },
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
            CoUninitialize,
        },
    },
    core::{Error, PCWSTR, Result},
};

pub fn bmp_to_png(bmp: &Path, png: &Path) -> Result<()> {
    // SAFETY: Only the import worker calls this, and the guard balances this MTA initialization.
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
    let _apartment = Apartment;

    let source: Vec<_> = bmp.as_os_str().encode_wide().chain([0]).collect();
    let destination: Vec<_> = png.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: Filenames are private, terminated scratch paths held alive for WIC. Each COM
    // object and its writable output live only inside this MTA and are released before it exits.
    unsafe {
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let decoder = factory.CreateDecoderFromFilename(
            PCWSTR(source.as_ptr()),
            None,
            GENERIC_READ,
            WICDecodeMetadataCacheOnDemand,
        )?;
        let bitmap = decoder.GetFrame(0)?;
        let (mut width, mut height) = (0, 0);
        bitmap.GetSize(&mut width, &mut height)?;
        if !(1..=8192).contains(&width)
            || !(1..=8192).contains(&height)
            || width * height > 16_777_216
        {
            return Err(Error::from(E_INVALIDARG));
        }
        let stream = factory.CreateStream()?;
        stream.InitializeFromFilename(PCWSTR(destination.as_ptr()), GENERIC_WRITE.0)?;
        let encoder = factory.CreateEncoder(&GUID_ContainerFormatPng, std::ptr::null())?;
        encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
        let (mut frame, mut options) = (None, None);
        encoder.CreateNewFrame(&mut frame, &mut options)?;
        let frame = frame.ok_or_else(|| Error::from(E_FAIL))?;
        frame.Initialize(options.as_ref())?;
        frame.WriteSource(&bitmap, std::ptr::null())?;
        frame.Commit()?;
        encoder.Commit()
    }
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: Exactly one successful initialization on this worker belongs to the guard.
        unsafe { CoUninitialize() };
    }
}
