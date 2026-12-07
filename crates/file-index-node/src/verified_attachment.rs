//! Handle-verified file read co-located in the `@atd/file-index` N-API addon so Windows ships
//! one native `.node` binary alongside the file index rather than a separate host-fs addon.
//! Error reasons stay domain-neutral (`verifiedRead*`) so callers own service-level mapping.

#[cfg(any(windows, test))]
use std::io::Read;
#[cfg(any(windows, test))]
use std::path::Path;

type Result<T> = std::result::Result<T, &'static str>;

#[cfg(windows)]
pub fn read(expected: &str, limit: u32) -> Result<Vec<u8>> {
    use std::fs::File;

    let expected = Path::new(expected);
    let display = file_index::windows_display_path(expected).ok_or("verifiedReadPathChanged")?;
    let file = File::open(expected).map_err(io_failure)?;
    let resolved = final_path(&file)?;
    verify_path(&display, &resolved)?;
    let info = file.metadata().map_err(io_failure)?;
    if !info.is_file() {
        return Err("verifiedReadUnsupported");
    }
    if info.len() > u64::from(limit) {
        return Err("verifiedReadTooLarge");
    }
    read_limited(file, limit)
}

#[cfg(not(windows))]
pub fn read(_expected: &str, _limit: u32) -> Result<Vec<u8>> {
    Err("verifiedReadUnsupported")
}

#[cfg(windows)]
fn final_path(file: &std::fs::File) -> Result<std::path::PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_NAME_NORMALIZED, GetFinalPathNameByHandleW, VOLUME_NAME_DOS,
    };

    const CAPACITY: u32 = 32_768;
    let mut path = vec![0_u16; CAPACITY as usize];
    // SAFETY: the file owns this live handle and the buffer is writable for CAPACITY units.
    let written = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            path.as_mut_ptr(),
            CAPACITY,
            FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
        )
    };
    if written == 0 {
        return Err(io_failure(std::io::Error::last_os_error()));
    }
    if written >= CAPACITY {
        return Err("verifiedReadPathChanged");
    }
    let actual = OsString::from_wide(&path[..written as usize]);
    file_index::windows_display_path(Path::new(&actual)).ok_or("verifiedReadPathChanged")
}

#[cfg(any(windows, test))]
fn verify_path(expected: &Path, actual: &Path) -> Result<()> {
    // Both are canonical. Preserve component case so NTFS case-sensitive directories cannot
    // turn a path difference into a match.
    if expected.is_absolute() && expected == actual {
        Ok(())
    } else {
        Err("verifiedReadPathChanged")
    }
}

#[cfg(any(windows, test))]
fn read_limited(file: impl Read, limit: u32) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take(u64::from(limit) + 1)
        .read_to_end(&mut bytes)
        .map_err(io_failure)?;
    if bytes.len() > limit as usize {
        return Err("verifiedReadTooLarge");
    }
    Ok(bytes)
}

#[cfg(any(windows, test))]
fn io_failure(error: std::io::Error) -> &'static str {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::NotFound | ErrorKind::NotADirectory => "verifiedReadMissing",
        _ => "verifiedReadUnreadable",
    }
}

#[cfg(test)]
mod tests {
    use super::{Path, read_limited, verify_path};

    #[test]
    fn verified_attachment_rejects_changed_identity_and_size() {
        let cwd = std::env::current_dir().unwrap();
        let expected = cwd.join("approved").join("notes.md");
        let changed = cwd.join("outside").join("notes.md");
        assert!(verify_path(&expected, &expected).is_ok());
        assert!(verify_path(Path::new("relative"), Path::new("relative")).is_err());
        assert_eq!(
            verify_path(&expected, &changed).unwrap_err(),
            "verifiedReadPathChanged"
        );
        assert_eq!(read_limited(&b"notes"[..], 5).unwrap(), b"notes");
        assert_eq!(
            read_limited(&b"longer"[..], 5).unwrap_err(),
            "verifiedReadTooLarge"
        );
    }
}
