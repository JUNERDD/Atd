use super::super::explorer_sparse::absolute_selection;
use ai_win_core::explorer_protocol::{MAX_PATHS, MAX_SELECTION_BYTES, Ticket};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::Duration,
};
use windows::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
};

const MAX_AGE: Duration = Duration::from_secs(180);
const REPARSE: u32 = FILE_ATTRIBUTE_REPARSE_POINT.0;

fn inbox() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("The Windows local app data directory is unavailable.")?;
    let name = if cfg!(debug_assertions) {
        "com.junerdd.ai.dev.handoff"
    } else {
        "com.junerdd.ai.handoff"
    };
    let path = base.join(name);
    match fs::create_dir(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.to_string()),
    }
    if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir() && m.file_attributes() & REPARSE == 0)
    {
        return Err("The Explorer handoff directory is invalid.".into());
    }
    Ok(path)
}

pub(super) fn publish(paths: &[PathBuf]) -> Result<Ticket, String> {
    if paths.is_empty() || paths.len() > MAX_PATHS || paths.iter().any(|p| !absolute_selection(p)) {
        return Err("Explorer supplied an invalid or oversized file selection.".into());
    }
    let directory = inbox()?;
    retire_expired(&directory);
    let data = serde_json::to_vec(paths).map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_SELECTION_BYTES {
        return Err("The Explorer selection is too large to transfer.".into());
    }
    let mut file = tempfile::Builder::new()
        .prefix("")
        .rand_bytes(23)
        .suffix(".json")
        .tempfile_in(directory)
        .map_err(|e| e.to_string())?;
    file.write_all(&data).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    let ticket = Ticket::try_from(
        file.path()
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
    )?;
    file.keep().map_err(|e| e.to_string())?;
    Ok(ticket)
}

fn retire_expired(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        if Ticket::try_from(entry.file_name().to_string_lossy().into_owned()).is_ok()
            && fs::symlink_metadata(entry.path()).is_ok_and(|meta| {
                meta.is_file()
                    && meta
                        .modified()
                        .ok()
                        .and_then(|m| m.elapsed().ok())
                        .is_some_and(|age| age > MAX_AGE)
            })
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

pub(super) fn consume(ticket: &Ticket) -> Result<Vec<PathBuf>, String> {
    let directory = inbox()?;
    // A private reservation directory makes rename a one-consumer claim without overwriting
    // another selection. The reservation cleans up both success and parse failures.
    let reservation = tempfile::tempdir_in(&directory).map_err(|e| e.to_string())?;
    let claimed = reservation.path().join("selection.json");
    fs::rename(directory.join(ticket.name()), &claimed).map_err(|e| e.to_string())?;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(claimed)
        .map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file()
        || meta.file_attributes() & REPARSE != 0
        || meta.len() > MAX_SELECTION_BYTES
        || meta
            .modified()
            .ok()
            .and_then(|m| m.elapsed().ok())
            .is_none_or(|age| age > MAX_AGE)
    {
        return Err("The Explorer selection has expired or is invalid.".into());
    }
    let mut data = Vec::new();
    file.take(MAX_SELECTION_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    let paths: Vec<PathBuf> =
        serde_json::from_slice(&data).map_err(|_| "Invalid Explorer handoff.")?;
    if data.len() as u64 > MAX_SELECTION_BYTES
        || paths.is_empty()
        || paths.len() > MAX_PATHS
        || paths.iter().any(|p| !absolute_selection(p))
    {
        return Err("The Explorer selection contains an invalid path.".into());
    }
    Ok(paths)
}
