use std::{ffi::c_void, mem::transmute};
use windows::{
    Win32::{
        Foundation::{E_FAIL, E_NOTIMPL, FreeLibrary, HMODULE},
        Media::MediaFoundation::*,
        System::{
            Com::CoTaskMemFree,
            LibraryLoader::{GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW},
        },
    },
    core::{Error, GUID, HRESULT, PCSTR, PCWSTR, Result, s, w},
};

type Export = unsafe extern "system" fn() -> isize;
type Startup = unsafe extern "system" fn(u32, u32) -> HRESULT;
type Shutdown = unsafe extern "system" fn() -> HRESULT;
type Enum = unsafe extern "system" fn(
    GUID,
    u32,
    *const MFT_REGISTER_TYPE_INFO,
    *const MFT_REGISTER_TYPE_INFO,
    *mut *mut Option<IMFActivate>,
    *mut u32,
) -> HRESULT;
type MakeAttributes = unsafe extern "system" fn(*mut Option<IMFAttributes>, u32) -> HRESULT;
type MakeType = unsafe extern "system" fn(*mut Option<IMFMediaType>) -> HRESULT;
type MakeSample = unsafe extern "system" fn(*mut Option<IMFSample>) -> HRESULT;
type MakeBuffer = unsafe extern "system" fn(u32, *mut Option<IMFMediaBuffer>) -> HRESULT;
type MakeWriter = unsafe extern "system" fn(
    PCWSTR,
    *mut c_void,
    *mut c_void,
    *mut Option<IMFSinkWriter>,
) -> HRESULT;

struct Library(HMODULE);

impl Library {
    fn system(name: PCWSTR) -> Result<Self> {
        // SAFETY: The name is a fixed, terminated system DLL and the search ignores user paths.
        unsafe { LoadLibraryExW(name, None, LOAD_LIBRARY_SEARCH_SYSTEM32) }.map(Self)
    }

    fn symbol(&self, name: PCSTR) -> Result<Export> {
        // SAFETY: The module stays loaded for this reference and names are fixed ASCII exports.
        unsafe { GetProcAddress(self.0, name) }.ok_or_else(|| Error::from(E_NOTIMPL))
    }
}

impl Drop for Library {
    fn drop(&mut self) {
        // SAFETY: This is this instance's owned LoadLibrary reference.
        let _ = unsafe { FreeLibrary(self.0) };
    }
}

// Keep both libraries loaded until every Media Foundation interface is released. Windows N
// can omit these DLLs, so even probing uses system-only dynamic linking.
pub(super) struct Runtime {
    platform: Library,
    writer: Library,
    shutdown: Shutdown,
}

impl Runtime {
    pub fn load() -> Result<Self> {
        let platform = Library::system(w!("mfplat.dll"))?;
        let writer = Library::system(w!("mfreadwrite.dll"))?;
        // SAFETY: These names and signatures match the Windows SDK ABI.
        let (startup, shutdown) = unsafe {
            (
                transmute::<Export, Startup>(platform.symbol(s!("MFStartup"))?),
                transmute::<Export, Shutdown>(platform.symbol(s!("MFShutdown"))?),
            )
        };
        // SAFETY: The startup version and flags are SDK constants; this guard owns shutdown.
        unsafe { startup(MF_VERSION, MFSTARTUP_FULL).ok()? };
        Ok(Self {
            platform,
            writer,
            shutdown,
        })
    }

    pub fn supports_h264(&self) -> Result<bool> {
        let mut activations = std::ptr::null_mut();
        let mut count = 0;
        let output = MFT_REGISTER_TYPE_INFO {
            guidMajorType: MFMediaType_Video,
            guidSubtype: MFVideoFormat_H264,
        };
        // SAFETY: MFTEnumEx writes a CoTaskMem array of interface references. Take and release
        // each interface before releasing the containing array.
        unsafe {
            let enumerate = transmute::<Export, Enum>(self.platform.symbol(s!("MFTEnumEx"))?);
            enumerate(
                MFT_CATEGORY_VIDEO_ENCODER,
                (MFT_ENUM_FLAG_SYNCMFT
                    | MFT_ENUM_FLAG_ASYNCMFT
                    | MFT_ENUM_FLAG_HARDWARE
                    | MFT_ENUM_FLAG_SORTANDFILTER)
                    .0 as u32,
                std::ptr::null(),
                &output,
                &mut activations,
                &mut count,
            )
            .ok()?;
            if !activations.is_null() {
                for index in 0..count as usize {
                    drop(activations.add(index).read());
                }
                CoTaskMemFree(Some(activations.cast()));
            }
        }
        Ok(count != 0)
    }

    pub fn media_type(&self) -> Result<IMFMediaType> {
        let mut out = None;
        // SAFETY: This typed export initializes the owned COM interface slot.
        unsafe {
            let make =
                transmute::<Export, MakeType>(self.platform.symbol(s!("MFCreateMediaType"))?);
            make(&mut out).ok()?;
        }
        out.ok_or_else(|| Error::from(E_FAIL))
    }

    pub fn writer(&self, path: PCWSTR, hardware: bool) -> Result<IMFSinkWriter> {
        use windows::core::Interface;
        let mut attrs = None;
        let mut sink = None;
        // SAFETY: SDK exports take initialized COM inputs and writable owned output slots.
        unsafe {
            let make_attributes = transmute::<Export, MakeAttributes>(
                self.platform.symbol(s!("MFCreateAttributes"))?,
            );
            make_attributes(&mut attrs, 2).ok()?;
            let attrs = attrs.ok_or_else(|| Error::from(E_FAIL))?;
            attrs.SetUINT32(
                &MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS,
                u32::from(hardware),
            )?;
            attrs.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1)?;
            let make_writer = transmute::<Export, MakeWriter>(
                self.writer.symbol(s!("MFCreateSinkWriterFromURL"))?,
            );
            make_writer(path, std::ptr::null_mut(), attrs.as_raw(), &mut sink).ok()?;
        }
        sink.ok_or_else(|| Error::from(E_FAIL))
    }

    #[cfg(test)]
    pub fn source_reader(&self, path: PCWSTR) -> Result<IMFSourceReader> {
        type MakeReader =
            unsafe extern "system" fn(PCWSTR, *mut c_void, *mut Option<IMFSourceReader>) -> HRESULT;
        let mut reader = None;
        // SAFETY: The fixed SDK export has this ABI and writes an owned interface. Resolve
        // it through the retained DLL so the test binary can run unrelated tests on Windows N.
        unsafe {
            let create = transmute::<Export, MakeReader>(
                self.writer.symbol(s!("MFCreateSourceReaderFromURL"))?,
            );
            create(path, std::ptr::null_mut(), &mut reader).ok()?;
        }
        reader.ok_or_else(|| Error::from(E_FAIL))
    }

    pub fn sample(&self, bytes: &[u8], time: i64, duration: i64) -> Result<IMFSample> {
        let length = u32::try_from(bytes.len()).map_err(|_| Error::from(E_FAIL))?;
        let mut sample = None;
        let mut buffer = None;
        // SAFETY: The SDK exports return owned interfaces. The successful Lock guarantees
        // capacity; copy only the requested byte length and unlock before submitting it.
        unsafe {
            let make_sample =
                transmute::<Export, MakeSample>(self.platform.symbol(s!("MFCreateSample"))?);
            let make_buffer =
                transmute::<Export, MakeBuffer>(self.platform.symbol(s!("MFCreateMemoryBuffer"))?);
            make_sample(&mut sample).ok()?;
            make_buffer(length, &mut buffer).ok()?;
            let sample = sample.ok_or_else(|| Error::from(E_FAIL))?;
            let buffer = buffer.ok_or_else(|| Error::from(E_FAIL))?;
            let mut destination = std::ptr::null_mut();
            let mut capacity = 0;
            buffer.Lock(&mut destination, Some(&mut capacity), None)?;
            if destination.is_null() || capacity < length {
                buffer.Unlock()?;
                return Err(Error::from(E_FAIL));
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), destination, bytes.len());
            buffer.Unlock()?;
            buffer.SetCurrentLength(length)?;
            sample.AddBuffer(&buffer)?;
            sample.SetSampleTime(time)?;
            sample.SetSampleDuration(duration)?;
            Ok(sample)
        }
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        // SAFETY: The SDK function remains loaded and balances this guard's successful startup.
        let _ = unsafe { (self.shutdown)() };
    }
}
