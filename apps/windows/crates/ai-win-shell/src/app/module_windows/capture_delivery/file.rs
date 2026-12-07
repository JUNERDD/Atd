mod destination;
pub(super) use destination::open_source;

use std::{
    fs::File,
    io::{self, Read, Seek, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

static COPYING: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Failure {
    Busy,
    Cancelled,
    Conflict,
    Destination,
    Extension,
    Io,
}

pub(super) struct CopySlot;

impl CopySlot {
    pub(super) fn take() -> Result<Self, Failure> {
        COPYING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
            .map(|_| Self)
            .map_err(|_| Failure::Busy)
    }
}

impl Drop for CopySlot {
    fn drop(&mut self) {
        COPYING.store(false, Ordering::Release);
    }
}

pub(super) struct Staged {
    file: tempfile::NamedTempFile,
    path: PathBuf,
    _directory: destination::Directory,
}

impl Staged {
    pub(super) fn commit(self, active: impl FnOnce() -> bool) -> Result<PathBuf, Failure> {
        if !active() {
            return Err(Failure::Cancelled);
        }
        self.file
            .persist_noclobber(&self.path)
            .map_err(|err| failure(err.error))?;
        Ok(self.path)
    }
}

fn failure(error: io::Error) -> Failure {
    if error.kind() == io::ErrorKind::AlreadyExists {
        Failure::Conflict
    } else {
        Failure::Io
    }
}

fn eligible(path: &Path, expected: &str) -> Result<(), Failure> {
    let name = path.file_name().ok_or(Failure::Destination)?;
    let Some(name_str) = name.to_str() else {
        return Err(Failure::Extension);
    };
    if !ai_win_core::capabilities::files::is_valid_windows_filename_segment(name_str)
        || path
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case(expected))
    {
        return Err(Failure::Extension);
    }
    Ok(())
}

pub(super) fn prepare_copy(
    mut source: File,
    destination: &Path,
    expected_extension: &str,
    active: impl Fn() -> bool,
) -> Result<Staged, Failure> {
    if !active() {
        return Err(Failure::Cancelled);
    }
    eligible(destination, expected_extension)?;
    let folder = destination.parent().ok_or(Failure::Destination)?;
    let directory = destination::Directory::open(folder)?;
    let path = directory
        .path()
        .join(destination.file_name().ok_or(Failure::Destination)?);
    match path.symlink_metadata() {
        Ok(_) => return Err(Failure::Conflict),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(Failure::Destination),
    }
    source.rewind().map_err(failure)?;
    let mut file = destination::stage(directory.path()).map_err(failure)?;
    write_capture(&mut source, &mut file, active)?;
    file.as_file().sync_all().map_err(failure)?;
    Ok(Staged {
        file,
        path,
        _directory: directory,
    })
}

fn write_capture(
    source: &mut File,
    output: &mut tempfile::NamedTempFile,
    active: impl Fn() -> bool,
) -> Result<(), Failure> {
    let mut buffer = vec![0; 128 * 1024];
    loop {
        if !active() {
            return Err(Failure::Cancelled);
        }
        let n = source.read(&mut buffer).map_err(failure)?;
        if n == 0 {
            return Ok(());
        }
        if !active() {
            return Err(Failure::Cancelled);
        }
        output.write_all(&buffer[..n]).map_err(failure)?;
    }
}

#[cfg(test)]
mod tests;
