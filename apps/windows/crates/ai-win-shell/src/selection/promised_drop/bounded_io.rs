use std::io::Write;

const CHUNK_BYTES: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Malformed,
    Unsupported,
    TooLarge,
    TooMany,
    Unreadable,
    Denied,
    NoSpace,
    Cancelled,
}

impl Error {
    pub fn reason(self) -> &'static str {
        match self {
            Self::Malformed | Self::Unreadable | Self::Cancelled => "unreadable",
            Self::Unsupported => "unsupported",
            Self::TooLarge => "tooLarge",
            Self::TooMany => "tooMany",
            Self::Denied => "denied",
            Self::NoSpace => "noSpace",
        }
    }

    pub fn io(error: std::io::Error) -> Self {
        match error.kind() {
            std::io::ErrorKind::StorageFull => Self::NoSpace,
            std::io::ErrorKind::PermissionDenied => Self::Denied,
            _ => Self::Unreadable,
        }
    }
}

pub fn copy_chunks(
    file: &mut impl Write,
    size: Option<u64>,
    limit: u64,
    active: &impl Fn() -> bool,
    mut read: impl FnMut(&mut [u8]) -> Result<usize, Error>,
) -> Result<u64, Error> {
    let mut buffer = [0u8; CHUNK_BYTES];
    let mut written = 0;
    let allowed = limit.min(size.unwrap_or(limit));
    loop {
        if !active() {
            return Err(Error::Cancelled);
        }
        let request = (allowed - written + 1).min(CHUNK_BYTES as u64) as usize;
        let count = read(&mut buffer[..request])?;
        if !active() {
            return Err(Error::Cancelled);
        }
        if count > request {
            return Err(Error::Malformed);
        }
        if count == 0 {
            break;
        }
        written += count as u64;
        if written > allowed {
            return Err(if written > limit {
                Error::TooLarge
            } else {
                Error::Malformed
            });
        }
        file.write_all(&buffer[..count]).map_err(Error::io)?;
    }
    if size.is_some_and(|expected| expected != written) {
        return Err(Error::Malformed);
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, io::Read};

    #[test]
    fn accepts_complete_content_with_or_without_a_declared_length() {
        let data = vec![42u8; CHUNK_BYTES + 1];
        for size in [None, Some(data.len() as u64)] {
            let mut source = data.as_slice();
            let mut output = Vec::new();
            let copied = copy_chunks(&mut output, size, data.len() as u64, &|| true, |buffer| {
                source.read(buffer).map_err(Error::io)
            });
            assert_eq!(copied, Ok(data.len() as u64));
            assert_eq!(output, data);
        }
    }

    #[test]
    fn refuses_oversize_or_incompatible_length() {
        for (size, limit, expected) in [
            (None, 2, Error::TooLarge),
            (Some(2), 3, Error::Malformed),
            (Some(4), 4, Error::Malformed),
        ] {
            let mut source = b"abc".as_slice();
            assert_eq!(
                copy_chunks(&mut Vec::new(), size, limit, &|| true, |buffer| {
                    source.read(buffer).map_err(Error::io)
                }),
                Err(expected)
            );
        }
    }

    #[test]
    fn unwritable_source_or_cancelled_reads_never_commit_the_current_chunk() {
        let live = Cell::new(true);
        let mut output = Vec::new();
        let cancelled = copy_chunks(&mut output, None, 10, &|| live.get(), |buffer| {
            live.set(false);
            buffer[0] = 4;
            Ok(1)
        });
        assert_eq!(cancelled, Err(Error::Cancelled));
        assert!(output.is_empty());
        let oversized_count = copy_chunks(&mut output, None, 10, &|| true, |buffer| {
            Ok(buffer.len() + 1)
        });
        assert_eq!(oversized_count, Err(Error::Malformed));
        assert!(output.is_empty());
        let failed = copy_chunks(&mut output, None, 10, &|| true, |_| Err(Error::Unreadable));
        assert_eq!(failed, Err(Error::Unreadable));
        assert!(output.is_empty());
    }
}
