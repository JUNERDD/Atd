#[cfg(windows)]
use {
    super::texture::Pixels,
    crate::win32::{
        apartment::WinrtMta,
        winrt_async::{WaitError, wait_operation},
    },
    std::{
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
            mpsc::{self, Receiver, TryRecvError},
        },
        thread,
        time::Duration,
    },
    windows::{
        Globalization::Language,
        Graphics::Imaging::{
            BitmapAlphaMode, BitmapBufferAccessMode, BitmapPixelFormat, SoftwareBitmap,
        },
        Media::Ocr::OcrEngine,
        Win32::{Foundation::E_INVALIDARG, System::WinRT::IMemoryBufferByteAccess},
        core::{Error, HSTRING, Interface, Result as WinResult},
    },
};

pub(super) struct Word {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[cfg(windows)]
pub(super) struct Recognition {
    pub words: Vec<Word>,
    pub complete: bool,
}

#[cfg(windows)]
pub(super) struct Readback {
    live: Arc<AtomicBool>,
    receive: Receiver<Result<Recognition, String>>,
}

#[cfg(windows)]
impl Readback {
    pub fn start(pixels: &Pixels) -> Result<Self, String> {
        if pixels.width == 0
            || pixels.height == 0
            || u64::from(pixels.width) * u64::from(pixels.height) > 32_000_000
            || u64::from(pixels.width) * u64::from(pixels.height) * 4 != pixels.bgra.len() as u64
        {
            return Err("Invalid OCR bitmap.".into());
        }
        let source = Pixels {
            width: pixels.width,
            height: pixels.height,
            bgra: pixels.bgra.clone(),
        };
        let live = Arc::new(AtomicBool::new(true));
        let active = live.clone();
        let (send, receive) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("atd-ocr".into())
            .spawn(move || {
                let result = WinrtMta::enter()
                    .map_err(|e| e.to_string())
                    .and_then(|_apartment| recognize(source, &active));
                let _ = send.send(result);
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { live, receive })
    }

    pub fn poll(&self) -> Result<Option<Recognition>, String> {
        match self.receive.try_recv() {
            Ok(result) => result.map(Some),
            Err(TryRecvError::Empty) => Ok(None),
            Err(TryRecvError::Disconnected) => Err("OCR stopped.".into()),
        }
    }
}

#[cfg(windows)]
impl Drop for Readback {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release)
    }
}

#[cfg(windows)]
fn recognize(source: Pixels, active: &AtomicBool) -> Result<Recognition, String> {
    let library_error = |e: Error| e.to_string();
    let langs = OcrEngine::AvailableRecognizerLanguages().map_err(library_error)?;
    if langs.Size().map_err(library_error)? == 0 {
        return Err("OCR_LANGUAGE_MISSING".into());
    }
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()
        .ok()
        .or_else(|| {
            ["zh-Hans", "en-US"].iter().find_map(|tag| {
                let lang = Language::CreateLanguage(&HSTRING::from(*tag)).ok()?;
                OcrEngine::TryCreateFromLanguage(&lang).ok()
            })
        })
        .or_else(|| {
            let first = langs.GetAt(0).ok()?;
            OcrEngine::TryCreateFromLanguage(&first).ok()
        })
        .ok_or("OCR_LANGUAGE_MISSING")?;
    let limit = OcrEngine::MaxImageDimension()
        .map_err(library_error)?
        .clamp(1, 8192);
    let largest = source.width.max(source.height);
    let scale = f64::from(limit.min(largest)) / f64::from(largest);
    let width = ((source.width as f64 * scale).round() as u32).max(1);
    let height = ((source.height as f64 * scale).round() as u32).max(1);
    let image = bitmap(&source, width, height).map_err(library_error)?;
    let sx = source.width as f32 / width as f32;
    let sy = source.height as f32 / height as f32;
    drop(source);
    if !active.load(Ordering::Acquire) {
        return Err("OCR cancelled.".into());
    }
    let op = engine.RecognizeAsync(&image).map_err(library_error)?;
    let lines = wait_operation(&op, active, Duration::from_secs(30))
        .map_err(|error| match error {
            WaitError::Cancelled | WaitError::TimedOut => "OCR cancelled or timed out.".into(),
            WaitError::Windows(err) => err.to_string(),
        })?
        .Lines()
        .map_err(library_error)?;
    let mut words = Vec::new();
    let mut count = 0;
    for line in lines {
        let line = line.Words().map_err(library_error)?;
        for word in line {
            let bounds = word.BoundingRect().map_err(library_error)?;
            let text = word.Text().map_err(library_error)?.to_string();
            count += text.chars().count();
            if !active.load(Ordering::Acquire) {
                return Err("OCR cancelled.".into());
            }
            if count > 8000 {
                return Ok(Recognition {
                    words,
                    complete: false,
                });
            }
            words.push(Word {
                text,
                x: bounds.X * sx,
                y: bounds.Y * sy,
                width: bounds.Width * sx,
                height: bounds.Height * sy,
            });
        }
    }
    Ok(Recognition {
        words,
        complete: true,
    })
}

#[cfg(windows)]
fn bitmap(source: &Pixels, width: u32, height: u32) -> WinResult<SoftwareBitmap> {
    let image = SoftwareBitmap::CreateWithAlpha(
        BitmapPixelFormat::Bgra8,
        width as i32,
        height as i32,
        BitmapAlphaMode::Ignore,
    )?;
    let lock = image.LockBuffer(BitmapBufferAccessMode::Write)?;
    let plane = lock.GetPlaneDescription(0)?;
    let reference = lock.CreateReference()?;
    let access: IMemoryBufferByteAccess = reference.cast()?;
    let (mut data, mut capacity) = (std::ptr::null_mut(), 0);
    // SAFETY: The exclusive lock and its reference stay alive throughout this copy. The slice
    // spans the reported buffer capacity. Each destination row is independently bounds checked.
    let dst = unsafe {
        access.GetBuffer(&mut data, &mut capacity)?;
        if data.is_null() {
            return Err(Error::from(E_INVALIDARG));
        }
        std::slice::from_raw_parts_mut(data, capacity as usize)
    };
    let stride = usize::try_from(plane.Stride).map_err(|_| Error::from(E_INVALIDARG))?;
    let start = usize::try_from(plane.StartIndex).map_err(|_| Error::from(E_INVALIDARG))?;
    for row in 0..height {
        let offset = start + row as usize * stride;
        let to = dst
            .get_mut(offset..offset + width as usize * 4)
            .ok_or_else(|| Error::from(E_INVALIDARG))?;
        let sy = row as u64 * source.height as u64 / height as u64;
        for (column, pixel) in to.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let sx = column as u64 * source.width as u64 / width as u64;
            let at = ((sy * source.width as u64 + sx) * 4) as usize;
            pixel.copy_from_slice(&source.bgra[at..at + 4]);
        }
    }
    drop(access);
    reference.Close()?;
    lock.Close()?;
    Ok(image)
}
