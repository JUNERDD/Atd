use super::Lease;
use std::{
    ffi::c_void,
    os::windows::fs::FileExt,
    sync::{Arc, Mutex},
};
use windows::{
    Win32::{
        Foundation::{
            E_POINTER, S_FALSE, S_OK, STG_E_ACCESSDENIED, STG_E_INVALIDFUNCTION, STG_E_READFAULT,
            STG_E_REVERTED,
        },
        System::Com::{
            IAgileObject, IAgileObject_Impl, ISequentialStream_Impl, IStream, IStream_Impl,
            LOCKTYPE, STATFLAG, STATSTG, STGC, STGM_READ, STGTY_STREAM, STREAM_SEEK,
            STREAM_SEEK_CUR, STREAM_SEEK_END, STREAM_SEEK_SET,
        },
    },
    core::{Error, HRESULT, Ref, Result, implement},
};

const READ_BYTES: usize = 64 * 1024;

pub(super) fn open(lease: Arc<Lease>, start: u64, length: u64) -> IStream {
    Body {
        lease,
        start,
        length,
        at: Mutex::new(0),
    }
    .into()
}

/// The read-only file handle is shareable across apartments. Each response gets an independent
/// seek cursor and may expose only its own HTTP byte range. Overlay revocation reaches clones.
#[implement(IStream, IAgileObject)]
struct Body {
    lease: Arc<Lease>,
    start: u64,
    length: u64,
    at: Mutex<u64>,
}

impl IAgileObject_Impl for Body_Impl {}

impl ISequentialStream_Impl for Body_Impl {
    fn Read(&self, destination: *mut c_void, size: u32, amount: *mut u32) -> HRESULT {
        // SAFETY: The IStream ABI gives an optional writable output count.
        unsafe {
            if !amount.is_null() {
                amount.write(0);
            }
        }
        if !self.lease.valid() {
            return STG_E_REVERTED;
        }
        if size == 0 {
            return S_OK;
        }
        if destination.is_null() {
            return E_POINTER;
        }
        let Some(media) = self.lease.media.upgrade() else {
            return STG_E_REVERTED;
        };
        let Ok(mut at) = self.at.lock() else {
            return STG_E_READFAULT;
        };
        let available = (self.length - *at).min(size.into()) as usize;
        let mut copied = 0;
        let mut bytes = [0u8; READ_BYTES];
        while copied < available {
            let count = (available - copied).min(READ_BYTES);
            let read = {
                // Windows FileExt::seek_read changes the underlying handle's file position.
                // Serialize it across clones and HTTP range bodies that share this file.
                let Ok(file) = media.file.lock() else {
                    return STG_E_READFAULT;
                };
                if !self.lease.valid() {
                    return STG_E_REVERTED;
                }
                let Ok(read) = file.seek_read(&mut bytes[..count], self.start + *at) else {
                    return STG_E_READFAULT;
                };
                read
            };
            if read == 0 {
                return STG_E_READFAULT;
            }
            if !self.lease.valid() {
                return STG_E_REVERTED;
            }
            // SAFETY: copied + read <= available <= size. The source is a distinct buffer.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    bytes.as_ptr(),
                    destination.cast::<u8>().add(copied),
                    read,
                );
                if !amount.is_null() {
                    amount.write((copied + read) as u32);
                }
            }
            copied += read;
            *at += read as u64;
        }
        if copied == size as usize {
            S_OK
        } else {
            S_FALSE
        }
    }

    fn Write(&self, _: *const c_void, _: u32, _: *mut u32) -> HRESULT {
        STG_E_ACCESSDENIED
    }
}

impl IStream_Impl for Body_Impl {
    fn Seek(&self, displacement: i64, origin: STREAM_SEEK, absolute: *mut u64) -> Result<()> {
        if !self.lease.valid() {
            return Err(Error::from(STG_E_REVERTED));
        }
        let mut at = self.at.lock().map_err(|_| Error::from(STG_E_READFAULT))?;
        let base = match origin {
            STREAM_SEEK_SET => 0,
            STREAM_SEEK_CUR => *at,
            STREAM_SEEK_END => self.length,
            _ => return Err(Error::from(STG_E_INVALIDFUNCTION)),
        };
        let next = base
            .checked_add_signed(displacement)
            .filter(|offset| *offset <= self.length)
            .ok_or_else(|| Error::from(STG_E_INVALIDFUNCTION))?;
        *at = next;
        // SAFETY: COM supplies the optional output pointer for the bounded stream position.
        unsafe {
            if !absolute.is_null() {
                absolute.write(next);
            }
        }
        Ok(())
    }

    fn SetSize(&self, _: u64) -> Result<()> {
        Err(Error::from(STG_E_ACCESSDENIED))
    }

    fn CopyTo(&self, _: Ref<'_, IStream>, _: u64, _: *mut u64, _: *mut u64) -> Result<()> {
        Err(Error::from(STG_E_INVALIDFUNCTION))
    }

    fn Commit(&self, _: &STGC) -> Result<()> {
        Err(Error::from(STG_E_ACCESSDENIED))
    }

    fn Revert(&self) -> Result<()> {
        Err(Error::from(STG_E_ACCESSDENIED))
    }

    fn LockRegion(&self, _: u64, _: u64, _: &LOCKTYPE) -> Result<()> {
        Err(Error::from(STG_E_INVALIDFUNCTION))
    }

    fn UnlockRegion(&self, _: u64, _: u64, _: u32) -> Result<()> {
        Err(Error::from(STG_E_INVALIDFUNCTION))
    }

    fn Stat(&self, out: *mut STATSTG, _: &STATFLAG) -> Result<()> {
        if !self.lease.valid() {
            return Err(Error::from(STG_E_REVERTED));
        }
        if out.is_null() {
            return Err(Error::from(E_POINTER));
        }
        let stat = STATSTG {
            r#type: STGTY_STREAM.0 as u32,
            cbSize: self.length,
            grfMode: STGM_READ,
            ..Default::default()
        };
        // SAFETY: COM supplies one writable STATSTG; no filename or other user data is returned.
        unsafe { out.write(stat) };
        Ok(())
    }

    fn Clone(&self) -> Result<IStream> {
        if !self.lease.valid() {
            return Err(Error::from(STG_E_REVERTED));
        }
        let at = *self.at.lock().map_err(|_| Error::from(STG_E_READFAULT))?;
        Ok(Body {
            lease: self.lease.clone(),
            start: self.start,
            length: self.length,
            at: Mutex::new(at),
        }
        .into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::module_windows::overlays::media::{Kind, Media, Preview};
    use ai_win_relay::{Endpoint, RelayState};
    use std::io::Write;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[test]
    fn native_stream_fills_a_request_larger_than_its_scratch_buffer() {
        let relay = RelayState::new().unwrap();
        let endpoint = Endpoint::new("http://127.0.0.1:1", "fixture", "fixture-a", 1).unwrap();
        relay.set_endpoint(Some(endpoint.clone()));
        let mut fixture = tempfile::NamedTempFile::new().unwrap();
        let png_header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x20\x00\x00\x00\x20";
        let expected: Vec<u8> = (0..READ_BYTES + 257).map(|at| (at % 251) as u8).collect();
        fixture.write_all(png_header).unwrap();
        fixture.write_all(&expected).unwrap();
        let fixture = fixture.into_temp_path();
        let media = Media::link(&fixture, Kind::Png).unwrap();
        let preview = Preview::new(media, relay, endpoint, Arc::new(AtomicBool::new(true)));
        let stream = open(
            preview.lease.clone(),
            png_header.len() as u64,
            expected.len() as u64,
        );
        let mut output = vec![0u8; expected.len()];
        let mut amount = 0;
        // SAFETY: The fixture owns the exact writable destination and count.
        let result = unsafe {
            stream.Read(
                output.as_mut_ptr().cast(),
                output.len() as u32,
                Some(&mut amount),
            )
        };
        assert_eq!(result, S_OK);
        assert_eq!(amount as usize, expected.len());
        assert_eq!(output, expected);
        let retained = preview.media.0._directory.path().to_path_buf();
        drop(preview);
        assert!(!retained.exists());
        drop(stream);
    }

    #[test]
    fn native_stream_cannot_seek_outside_its_range_or_survive_revocation() {
        let relay = RelayState::new().unwrap();
        let current = Endpoint::new("http://127.0.0.1:1", "fixture", "fixture-a", 1).unwrap();
        relay.set_endpoint(Some(current.clone()));
        let mut fixture = tempfile::NamedTempFile::new().unwrap();
        let png_header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x20\x00\x00\x00\x20";
        fixture.write_all(png_header).unwrap();
        let fixture = fixture.into_temp_path();
        let media = Media::link(&fixture, Kind::Png).unwrap();
        let preview = Preview::new(
            media.clone(),
            relay.clone(),
            current.clone(),
            Arc::new(AtomicBool::new(true)),
        );
        let stream = open(preview.lease.clone(), 8, 5);
        drop(fixture);

        let mut value = [0u8; 16];
        let mut read = 0u32;
        // SAFETY: This exercises the test-owned COM object with an exact writable buffer.
        unsafe {
            assert_eq!(
                stream.Read(
                    value.as_mut_ptr().cast(),
                    value.len() as u32,
                    Some(&mut read)
                ),
                S_FALSE
            );
            assert_eq!(read, 5);
            assert_eq!(&value[..5], &png_header[8..13]);
            assert_eq!(
                stream.Read(value.as_mut_ptr().cast(), value.len() as u32, None),
                S_FALSE
            );
            assert!(stream.Seek(6, STREAM_SEEK_SET, None).is_err());
            stream.Seek(1, STREAM_SEEK_SET, None).unwrap();
            let cloned = stream.Clone().unwrap();
            drop(preview);
            assert_eq!(
                cloned.Read(value.as_mut_ptr().cast(), 1, Some(&mut read)),
                STG_E_REVERTED
            );
            assert_eq!(read, 0);

            let origin = Arc::new(AtomicBool::new(true));
            let preview = Preview::new(
                media.clone(),
                relay.clone(),
                current.clone(),
                origin.clone(),
            );
            let old_stream = open(preview.lease.clone(), 0, 24);
            origin.store(false, Ordering::Release);
            assert_eq!(
                old_stream.Read(value.as_mut_ptr().cast(), 1, Some(&mut read)),
                STG_E_REVERTED
            );
            assert_eq!(read, 0);

            let preview = Preview::new(
                media,
                relay.clone(),
                current,
                Arc::new(AtomicBool::new(true)),
            );
            let stream = open(preview.lease.clone(), 0, 24);
            let replacement =
                Endpoint::new("http://127.0.0.1:1", "fixture", "fixture-b", 2).unwrap();
            relay.set_endpoint(Some(replacement));
            assert_eq!(
                stream.Read(value.as_mut_ptr().cast(), 1, Some(&mut read)),
                STG_E_REVERTED
            );
            assert_eq!(read, 0);
        }
    }
}
