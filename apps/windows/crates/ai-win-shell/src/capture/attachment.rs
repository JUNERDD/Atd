#[cfg_attr(not(windows), allow(dead_code))]
mod format;
#[cfg(windows)]
use {
    super::texture::Pixels,
    crate::{capabilities::client::Service, win32::apartment::ComMta},
    ai_win_relay::{Endpoint, RelayState},
    std::{
        io::Read,
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
            mpsc::{self, Receiver, TryRecvError},
        },
    },
    windows::{
        Win32::{
            Foundation::E_INVALIDARG,
            Graphics::Imaging::*,
            System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        },
        core::{Error, Result as WinResult},
    },
};

#[cfg(windows)]
const MAX_BYTES: u64 = 64 * 1024 * 1024;

#[cfg(windows)]
pub(super) struct Loading {
    live: Arc<AtomicBool>,
    receive: Receiver<Result<Pixels, String>>,
}

#[cfg(windows)]
impl Loading {
    pub fn start(
        relay: &Arc<RelayState>,
        api: Service,
        endpoint: Endpoint,
        id: &str,
    ) -> Result<Self, String> {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err("Invalid image attachment.".into());
        }
        let route = format!("/v1/resources/{id}");
        let (send, receive) = mpsc::sync_channel(1);
        let live = Arc::new(AtomicBool::new(true));
        let stop = live.clone();
        relay.spawn_blocking(move || {
            let active =
                || stop.load(Ordering::Acquire) && api.endpoint().as_ref() == Ok(&endpoint);
            let result = (|| {
                if !active() {
                    return Err("Edit cancelled.".into());
                }
                let response = api.request(&endpoint, reqwest::Method::GET, &route, None)?;
                if !response.status().is_success()
                    || response.content_length().is_some_and(|n| n > MAX_BYTES)
                {
                    return Err("Image attachment is unavailable or too large.".into());
                }
                let mut bytes = Vec::new();
                response
                    .take(MAX_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "Could not read image attachment.")?;
                if !active() || bytes.len() as u64 > MAX_BYTES {
                    return Err("Image edit cancelled or attachment too large.".into());
                }
                let result = {
                    let _apartment = ComMta::enter().map_err(|e| e.to_string())?;
                    decode(&bytes)
                };
                result.map_err(|e| {
                    use windows::Win32::Foundation::{
                        REGDB_E_CLASSNOTREG, WINCODEC_ERR_COMPONENTNOTFOUND,
                    };
                    if matches!(
                        e.code(),
                        REGDB_E_CLASSNOTREG | WINCODEC_ERR_COMPONENTNOTFOUND
                    ) {
                        "A Windows image codec for this attachment is unavailable.".into()
                    } else {
                        format!("Windows could not decode this image attachment: {e}")
                    }
                })
            })();
            let _ = send.send(result);
        });
        Ok(Self { live, receive })
    }

    pub fn poll(&self) -> Result<Option<Pixels>, String> {
        match self.receive.try_recv() {
            Ok(result) => result.map(Some),
            Err(TryRecvError::Empty) => Ok(None),
            Err(TryRecvError::Disconnected) => Err("Image decoder stopped.".into()),
        }
    }
}

#[cfg(windows)]
impl Drop for Loading {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}

#[cfg(windows)]
fn decode(bytes: &[u8]) -> WinResult<Pixels> {
    let decoder_id = match format::identify(bytes).ok_or(Error::from(E_INVALIDARG))? {
        format::Format::Png => CLSID_WICPngDecoder,
        format::Format::Jpeg => CLSID_WICJpegDecoder,
        format::Format::Gif => CLSID_WICGifDecoder,
        format::Format::Bmp => CLSID_WICBmpDecoder,
        format::Format::Tiff => CLSID_WICTiffDecoder,
        format::Format::Webp => CLSID_WICWebpDecoder,
        format::Format::Heif => CLSID_WICHeifDecoder,
    };
    // SAFETY: Fixed system decoder and converter, bytes live longer than every COM object
    // accessing the memory stream. Dimensions and allocation size are checked before CopyPixels.
    unsafe {
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let stream = factory.CreateStream()?;
        stream.InitializeFromMemory(bytes)?;
        let decoder: IWICBitmapDecoder = CoCreateInstance(&decoder_id, None, CLSCTX_INPROC_SERVER)?;
        decoder.Initialize(&stream, WICDecodeMetadataCacheOnDemand)?;
        let frame = decoder.GetFrame(0)?;
        let (mut width, mut height) = (0, 0);
        frame.GetSize(&mut width, &mut height)?;
        let size = u64::from(width) * u64::from(height);
        if size == 0 || size > 32_000_000 {
            return Err(Error::from(E_INVALIDARG));
        }
        let converter = factory.CreateFormatConverter()?;
        converter.Initialize(
            &frame,
            &GUID_WICPixelFormat32bppBGRA,
            WICBitmapDitherTypeNone,
            None,
            0.0,
            WICBitmapPaletteTypeCustom,
        )?;
        let mut bgra = vec![0; size as usize * 4];
        converter.CopyPixels(std::ptr::null(), width * 4, &mut bgra)?;
        Ok(Pixels {
            width,
            height,
            bgra,
        })
    }
}

#[cfg(all(windows, test))]
mod native_test;
