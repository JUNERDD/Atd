use super::{
    super::Medium,
    MAX_FILE_BYTES,
    bounded_io::{Error, copy_chunks},
};
use std::io::Write;
use windows::{
    Win32::{
        Foundation::{
            DV_E_FORMATETC, DV_E_TYMED, E_ACCESSDENIED, E_NOTIMPL, STG_E_ACCESSDENIED,
            STG_E_INVALIDFUNCTION,
        },
        System::Com::{IDataObject, IStream, STREAM_SEEK_SET, TYMED_HGLOBAL, TYMED_ISTREAM},
    },
    core::HRESULT,
};

pub(super) fn copy_contents(
    data: &IDataObject,
    format: u16,
    index: usize,
    file: &mut impl Write,
    size: Option<u64>,
    limit: u64,
    active: &impl Fn() -> bool,
) -> Result<u64, Error> {
    let index = i32::try_from(index).map_err(|_| Error::Malformed)?;
    let medium = match Medium::get_indexed(data, format, index, TYMED_ISTREAM) {
        Ok(stream) => stream,
        Err(error) if matches!(error.code(), DV_E_TYMED | DV_E_FORMATETC) => {
            if !active() {
                return Err(Error::Cancelled);
            }
            Medium::get_indexed(data, format, index, TYMED_HGLOBAL)
                .map_err(|error| com_error(error.code()))?
        }
        Err(error) => return Err(com_error(error.code())),
    };
    if !active() {
        return Err(Error::Cancelled);
    }
    if let Some(stream) = medium.stream() {
        return copy_stream(stream, file, size, limit, active);
    }
    let allocated = medium.global_size().ok_or(Error::Unreadable)? as u64;
    // GlobalSize is the allocation size, which can exceed the provider's announced file size.
    let actual = size.unwrap_or(allocated);
    if allocated > MAX_FILE_BYTES || actual > limit {
        return Err(Error::TooLarge);
    }
    if allocated < actual {
        return Err(Error::Malformed);
    }
    if actual != 0 {
        let written = medium.with_global(MAX_FILE_BYTES as usize, |bytes| {
            file.write_all(&bytes[..actual as usize])
        });
        written.ok_or(Error::Unreadable)?.map_err(Error::io)?;
    }
    if !active() {
        return Err(Error::Cancelled);
    }
    Ok(actual)
}

fn copy_stream(
    stream: &IStream,
    file: &mut impl Write,
    size: Option<u64>,
    limit: u64,
    active: &impl Fn() -> bool,
) -> Result<u64, Error> {
    // SAFETY: The medium owns this IStream on the same apartment throughout the transfer.
    if let Err(error) = unsafe { stream.Seek(0, STREAM_SEEK_SET, None) }
        && !matches!(error.code(), E_NOTIMPL | STG_E_INVALIDFUNCTION)
    {
        return Err(com_error(error.code()));
    }
    copy_chunks(file, size, limit, active, |buffer| {
        let mut read = 0;
        // SAFETY: The stack buffer is writable up to buffer.len() for this synchronous COM call.
        unsafe {
            stream.Read(
                buffer.as_mut_ptr().cast(),
                buffer.len() as u32,
                Some(&mut read),
            )
        }
        .ok()
        .map_err(|error| com_error(error.code()))?;
        Ok(read as usize)
    })
}

pub(super) fn com_error(status: HRESULT) -> Error {
    match status {
        E_ACCESSDENIED | STG_E_ACCESSDENIED => Error::Denied,
        _ => Error::Unreadable,
    }
}
