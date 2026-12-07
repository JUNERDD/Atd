use base64::{Engine, engine::general_purpose::STANDARD};
use windows::{
    Win32::{
        Foundation::{E_FAIL, E_INVALIDARG, SIZE},
        Graphics::{
            Gdi::{DeleteObject, HPALETTE},
            Imaging::*,
        },
        System::Com::*,
        UI::Shell::*,
    },
    core::{GUID, HSTRING, Interface, Result},
};

pub(super) fn icon(path: &HSTRING) -> Result<String> {
    // SAFETY: the shell owns the requested installed item's bitmap; release it after WIC copies it.
    unsafe {
        let item: IShellItemImageFactory = SHCreateItemFromParsingName(path, None)?;
        let hbm = item.GetImage(SIZE { cx: 32, cy: 32 }, SIIGBF_ICONONLY)?;
        let factory = factory();
        let bitmap = factory
            .and_then(|f| f.CreateBitmapFromHBITMAP(hbm, HPALETTE::default(), WICBitmapUseAlpha));
        let _ = DeleteObject(hbm.into());
        let data = encode(&bitmap?.cast()?, &GUID_ContainerFormatPng, 32, 49_152)?;
        Ok(STANDARD.encode(data))
    }
}

fn factory() -> Result<IWICImagingFactory> {
    // SAFETY: caller has a COM apartment; factory is used only within it.
    unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }
}

pub(super) fn jpeg(width: u32, height: u32, pixels: &[u8]) -> Result<Vec<u8>> {
    let stride = width.checked_mul(4).ok_or(E_INVALIDARG)?;
    if stride.checked_mul(height).map(|n| n as usize) != Some(pixels.len()) {
        return Err(E_INVALIDARG.into());
    }
    // SAFETY: buffer matches the declared image geometry and remains live through the encoder.
    let src = unsafe {
        factory()?.CreateBitmapFromMemory(
            width,
            height,
            &GUID_WICPixelFormat32bppBGRA,
            stride,
            pixels,
        )?
    };
    encode(&src.cast()?, &GUID_ContainerFormatJpeg, 1280, 1_048_576)
}

pub(super) fn preview_jpeg(data: &str) -> Result<(u32, u32, String)> {
    if data.len() > 1_653_336 {
        return Err(E_INVALIDARG.into());
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| windows::core::Error::from(E_INVALIDARG))?;
    // SAFETY: decode only an in-memory frame from the attested, selected browser session.
    unsafe {
        let stream = SHCreateMemStream(Some(&bytes)).ok_or(E_FAIL)?;
        let decoder = factory()?.CreateDecoderFromStream(
            &stream,
            std::ptr::null(),
            WICDecodeMetadataCacheOnLoad,
        )?;
        if decoder.GetContainerFormat()? != GUID_ContainerFormatJpeg {
            return Err(E_INVALIDARG.into());
        }
        let src = decoder.GetFrame(0)?;
        let (mut w, mut h) = (0, 0);
        src.GetSize(&mut w, &mut h)?;
        if w == 0 || h == 0 || w.max(h) > 8192 || u64::from(w) * u64::from(h) > 33_554_432 {
            return Err(E_INVALIDARG.into());
        }
        if w.max(h) <= 1280 && bytes.len() <= 1_048_576 {
            return Ok((w, h, data.to_owned()));
        }
        let jpeg = encode(&src.cast()?, &GUID_ContainerFormatJpeg, 1280, 1_048_576)?;
        let (w, h) = scaled(w, h, 1280);
        Ok((w, h, STANDARD.encode(jpeg)))
    }
}
fn encode(
    src: &IWICBitmapSource,
    container: &GUID,
    limit: u32,
    max_bytes: usize,
) -> Result<Vec<u8>> {
    // SAFETY: COM stream, encoder, frame and bitmap remain owned until finalization.
    unsafe {
        let f = factory()?;
        let (mut w, mut h) = (0, 0);
        src.GetSize(&mut w, &mut h)?;
        if w == 0 || h == 0 || w.max(h) > 16384 {
            return Err(E_INVALIDARG.into());
        }
        let (w, h) = scaled(w, h, limit);
        let scaler = f.CreateBitmapScaler()?;
        scaler.Initialize(src, w, h, WICBitmapInterpolationModeFant)?;
        let stream = SHCreateMemStream(None).ok_or(E_FAIL)?;
        let encoder = f.CreateEncoder(container, std::ptr::null())?;
        encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
        let (mut frame, mut options) = (None, None);
        encoder.CreateNewFrame(&mut frame, &mut options)?;
        let frame = frame.ok_or(E_FAIL)?;
        frame.Initialize(options.as_ref())?;
        let mut format = if *container == GUID_ContainerFormatJpeg {
            GUID_WICPixelFormat24bppBGR
        } else {
            GUID_WICPixelFormat32bppBGRA
        };
        frame.SetSize(w, h)?;
        frame.SetPixelFormat(&mut format)?;
        frame.WriteSource(&scaler, std::ptr::null())?;
        frame.Commit()?;
        encoder.Commit()?;
        let mut stat = STATSTG::default();
        stream.Stat(&mut stat, STATFLAG_NONAME)?;
        if stat.cbSize == 0 || stat.cbSize > max_bytes as u64 {
            return Err(E_INVALIDARG.into());
        }
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        let mut data = vec![0; stat.cbSize as usize];
        let mut read = 0;
        stream
            .Read(data.as_mut_ptr().cast(), data.len() as u32, Some(&mut read))
            .ok()?;
        if read as usize != data.len() {
            return Err(E_FAIL.into());
        }
        Ok(data)
    }
}
pub(super) fn scaled(w: u32, h: u32, limit: u32) -> (u32, u32) {
    let d = w.max(h).max(limit);
    ((w * limit / d).max(1), (h * limit / d).max(1))
}
