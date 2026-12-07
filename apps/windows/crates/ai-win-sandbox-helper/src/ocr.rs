use std::error::Error;
use std::ffi::OsString;
use std::io::Write;
use std::path::Path;
use windows::Data::Pdf::{PdfDocument, PdfPage, PdfPageRenderOptions};
use windows::Globalization::Language;
use windows::Graphics::Imaging::{
    BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapPixelFormat, SoftwareBitmap,
};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::{FileAccessMode, StorageFile, Streams::InMemoryRandomAccessStream};
use windows::Win32::Storage::Packaging::Appx::{
    GetCurrentApplicationUserModelId, GetCurrentPackageFamilyName, GetCurrentPackageFullName,
};
use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize};
use windows::core::HSTRING;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

struct Apartment;

impl Apartment {
    fn enter() -> Result<Self> {
        // SAFETY: Each invocation is a new helper process on its main thread.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: Paired on this thread with the successful initialization in enter.
        unsafe { RoUninitialize() };
    }
}

fn file(path: &OsString) -> Result<StorageFile> {
    if !Path::new(path).is_absolute() {
        return Err("Expected an absolute path".into());
    }
    Ok(StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str()))?.join()?)
}

fn identity_string(
    query: unsafe fn(
        *mut u32,
        Option<windows::core::PWSTR>,
    ) -> windows::Win32::Foundation::WIN32_ERROR,
) -> Result<String> {
    use windows::Win32::Foundation::{
        APPMODEL_ERROR_NO_APPLICATION, APPMODEL_ERROR_NO_PACKAGE, ERROR_INSUFFICIENT_BUFFER,
        ERROR_SUCCESS,
    };
    let mut length = 0;
    // SAFETY: The size-only query uses a valid length and does not write a string.
    let identity = unsafe { query(&mut length, None) };
    if identity == APPMODEL_ERROR_NO_PACKAGE || identity == APPMODEL_ERROR_NO_APPLICATION {
        return Err(
            "ocr_package_identity_missing: register the Windows app package for this helper".into(),
        );
    }
    if identity != ERROR_INSUFFICIENT_BUFFER || !(2..=65536).contains(&length) {
        return Err(format!("ocr_identity_query_failed: {}", identity.0).into());
    }
    let mut data = vec![0u16; length as usize];
    // SAFETY: The buffer has the requested capacity and remains valid throughout the call.
    let result = unsafe { query(&mut length, Some(windows::core::PWSTR(data.as_mut_ptr()))) };
    if result != ERROR_SUCCESS {
        return Err(format!("ocr_identity_query_failed: {}", result.0).into());
    }
    let end = data
        .iter()
        .position(|&c| c == 0)
        .ok_or("invalid Windows package identity")?;
    Ok(String::from_utf16(&data[..end])?)
}

struct HelperIdentity {
    full_name: String,
    family: String,
    application: String,
}

fn helper_identity() -> Result<HelperIdentity> {
    let full_name = identity_string(GetCurrentPackageFullName)?;
    let family = identity_string(GetCurrentPackageFamilyName)?;
    let application = identity_string(GetCurrentApplicationUserModelId)?;
    let expected_family = family.rsplit_once('_').is_some_and(|(name, publisher_id)| {
        matches!(name, "com.junerdd.ai" | "com.junerdd.ai.dev") && !publisher_id.is_empty()
    });
    if !expected_family || application != format!("{family}!SandboxHelper") {
        return Err(
            "ocr_package_identity_mismatch: expected the registered SandboxHelper application"
                .into(),
        );
    }
    Ok(HelperIdentity {
        full_name,
        family,
        application,
    })
}

pub fn status() -> Result<()> {
    let _apartment = Apartment::enter()?;
    let identity = helper_identity()?;
    let available = OcrEngine::AvailableRecognizerLanguages()?;
    let mut languages = Vec::new();
    for index in 0..available.Size()? {
        languages.push(available.GetAt(index)?.LanguageTag()?.to_string_lossy());
    }
    println!(
        "{}",
        serde_json::json!({
            "packageFullName": identity.full_name,
            "packageFamilyName": identity.family,
            "appUserModelId": identity.application,
            "languages": languages
        })
    );
    Ok(())
}

fn recognizer() -> Result<OcrEngine> {
    helper_identity()?;
    let languages = OcrEngine::AvailableRecognizerLanguages()?;
    if languages.Size()? == 0 {
        return Err("ocr_language_missing: install a Windows OCR language pack".into());
    }
    if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
        return Ok(engine);
    }
    for tag in ["zh-Hans", "en-US"] {
        if let Ok(language) = Language::CreateLanguage(&HSTRING::from(tag))
            && let Ok(engine) = OcrEngine::TryCreateFromLanguage(&language)
        {
            return Ok(engine);
        }
    }
    OcrEngine::TryCreateFromLanguage(&languages.GetAt(0)?)
        .map_err(|error| format!("ocr_engine_failed: {error}").into())
}

/// Render exactly one page at a bounded resolution before running the installed OCR language.
pub fn run(args: &[OsString]) -> Result<()> {
    let [input, number] = args else {
        return Err("Expected PDF path and page number".into());
    };
    let _apartment = Apartment::enter()?;
    let engine = recognizer()?;
    let page_number: u32 = number.to_str().ok_or("Invalid page number")?.parse()?;
    let document = PdfDocument::LoadFromFileAsync(&file(input)?)?.join()?;
    let page = document.GetPage(
        page_number
            .checked_sub(1)
            .ok_or("Page numbers start at 1")?,
    )?;
    let stream = page_stream(&page, OcrEngine::MaxImageDimension()?.min(4096), false)?;
    let image = BitmapDecoder::CreateAsync(&stream)?
        .join()?
        .GetSoftwareBitmapConvertedAsync(BitmapPixelFormat::Gray8, BitmapAlphaMode::Ignore)?
        .join()?;
    recognize(&engine, &image)
}

fn page_stream(page: &PdfPage, limit: u32, png: bool) -> Result<InMemoryRandomAccessStream> {
    let size = page.Size()?;
    if !size.Width.is_finite()
        || !size.Height.is_finite()
        || size.Width <= 0.0
        || size.Height <= 0.0
    {
        return Err("Invalid PDF page dimensions".into());
    }
    let limit = limit as f32;
    let scale = (limit / size.Width.max(size.Height)).min(2.0);
    let render = PdfPageRenderOptions::new()?;
    render.SetDestinationWidth((size.Width * scale).round().max(1.0) as u32)?;
    render.SetDestinationHeight((size.Height * scale).round().max(1.0) as u32)?;
    if png {
        render.SetBitmapEncoderId(BitmapEncoder::PngEncoderId()?)?;
    }
    let stream = InMemoryRandomAccessStream::new()?;
    page.RenderWithOptionsToStreamAsync(&stream, &render)?
        .join()?;
    stream.Seek(0)?;
    Ok(stream)
}

pub fn page_count(input: &OsString) -> Result<()> {
    let _apartment = Apartment::enter()?;
    let document = PdfDocument::LoadFromFileAsync(&file(input)?)?.join()?;
    println!("{}", document.PageCount()?);
    Ok(())
}

pub fn render_pages(args: &[OsString]) -> Result<()> {
    let [input, directory, pages @ ..] = args else {
        return Err("Expected PDF path, output directory and optional first and last page".into());
    };
    let directory = Path::new(directory);
    if !directory.is_absolute() || pages.len() > 2 {
        return Err("Expected an absolute output directory and at most two page numbers".into());
    }
    let _apartment = Apartment::enter()?;
    let document = PdfDocument::LoadFromFileAsync(&file(input)?)?.join()?;
    let count = document.PageCount()?;
    let number = |index: usize, default| -> Result<u32> {
        match pages.get(index) {
            Some(arg) => Ok(arg.to_str().ok_or("Invalid page number")?.parse()?),
            None => Ok(default),
        }
    };
    let first = number(0, 1)?;
    let last = number(1, count)?.min(count);
    if first < 1 || last < first {
        return Err("Invalid PDF page range".into());
    }
    std::fs::create_dir_all(directory)?;
    for i in first..=last {
        let stream = page_stream(&document.GetPage(i - 1)?, 1600, true)?;
        let bytes = u32::try_from(stream.Size()?)?;
        if !(1..=32 * 1024 * 1024).contains(&bytes) {
            return Err("PDF page exceeds the encoded image budget".into());
        }
        let reader =
            windows::Storage::Streams::DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
        if reader.LoadAsync(bytes)?.join()? != bytes {
            return Err("Incomplete PDF page image".into());
        }
        let mut image = vec![0u8; bytes as usize];
        reader.ReadBytes(&mut image)?;
        let out = directory.join(format!("page-{i}.png"));
        let mut file = std::fs::File::create_new(&out)?;
        if let Err(err) = file.write_all(&image) {
            drop(file);
            std::fs::remove_file(&out)?;
            return Err(err.into());
        }
        println!("{}", out.display());
    }
    Ok(())
}

fn recognize(engine: &OcrEngine, image: &SoftwareBitmap) -> Result<()> {
    let result = engine
        .RecognizeAsync(image)
        .and_then(|operation| operation.join())
        .map_err(|error| format!("ocr_recognition_failed: {error}"))?;
    for line in result.Lines()? {
        println!("{}", line.Text()?);
    }
    Ok(())
}

pub fn image_ocr(args: &[OsString]) -> Result<()> {
    let [input] = args else {
        return Err("Expected an image path".into());
    };
    let _apartment = Apartment::enter()?;
    let engine = recognizer()?;
    let source = file(input)?.OpenAsync(FileAccessMode::Read)?.join()?;
    let decoder = BitmapDecoder::CreateAsync(&source)?.join()?;
    let limit = OcrEngine::MaxImageDimension()?.min(4096);
    if !(1..=limit).contains(&decoder.PixelWidth()?)
        || !(1..=limit).contains(&decoder.PixelHeight()?)
    {
        return Err("Image dimensions exceed the OCR pixel budget".into());
    }
    let image = decoder
        .GetSoftwareBitmapConvertedAsync(BitmapPixelFormat::Gray8, BitmapAlphaMode::Ignore)?
        .join()?;
    recognize(&engine, &image)
}

/// Decode with the installed Windows image codecs and write into the caller's new output file.
pub fn image_jpeg(args: &[OsString]) -> Result<()> {
    let [input, output] = args else {
        return Err("Expected image and JPEG output paths".into());
    };
    let _apartment = Apartment::enter()?;
    let source = file(input)?.OpenAsync(FileAccessMode::Read)?.join()?;
    let decoder = BitmapDecoder::CreateAsync(&source)?.join()?;
    let pixels = u64::from(decoder.PixelWidth()?) * u64::from(decoder.PixelHeight()?);
    if pixels == 0 || pixels > 100_000_000 {
        return Err("Image dimensions exceed the decoded pixel budget".into());
    }
    let bitmap = decoder
        .GetSoftwareBitmapConvertedAsync(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore)?
        .join()?;
    let destination = file(output)?.OpenAsync(FileAccessMode::ReadWrite)?.join()?;
    destination.SetSize(0)?;
    let encoder =
        BitmapEncoder::CreateAsync(BitmapEncoder::JpegEncoderId()?, &destination)?.join()?;
    encoder.SetSoftwareBitmap(&bitmap)?;
    encoder.FlushAsync()?.join()?;
    Ok(())
}
