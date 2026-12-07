use crate::protocol::{MAX_PATHS, MAX_SELECTION_BYTES, Ticket};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf, Prefix},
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

pub fn normalize_selection(path: &Path) -> Option<PathBuf> {
    let text = path.to_str()?;
    let candidate = if let Some(unc) = text
        .get(..8)
        .filter(|prefix| prefix.eq_ignore_ascii_case(r"\\?\UNC\"))
    {
        PathBuf::from(format!(r"\\{}", &text[unc.len()..]))
    } else {
        PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(text))
    };
    absolute_selection(&candidate).then_some(candidate)
}

pub fn absolute_selection(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    path.is_absolute()
        && matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(..))
        && path
            .to_str()
            .is_some_and(|text| !text.chars().any(char::is_control) && !text.ends_with([' ', '.']))
        && path.components().skip(1).all(|part| match part {
            Component::RootDir => true,
            Component::Normal(name) => name.to_str().is_some_and(|name| {
                !name.ends_with([' ', '.'])
                    && !name.contains([':', '*', '?', '"', '<', '>', '|'])
                    && ![
                        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6",
                        "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6",
                        "LPT7", "LPT8", "LPT9",
                    ]
                    .contains(
                        &name
                            .split('.')
                            .next()
                            .unwrap_or("")
                            .to_ascii_uppercase()
                            .as_str(),
                    )
            }),
            _ => false,
        })
}

pub fn publish(paths: &[PathBuf]) -> Result<Ticket, String> {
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

pub fn discard(ticket: &Ticket) {
    if let Ok(directory) = inbox() {
        let _ = fs::remove_file(directory.join(ticket.name()));
    }
}

pub fn consume(ticket: &Ticket) -> Result<Vec<PathBuf>, String> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_extended_drive_and_unc_paths_and_rejects_namespaces_and_streams() {
        for (raw, expected) in [
            (r"\\?\C:\test\file.txt", r"C:\test\file.txt"),
            (r"\\?\UNC\fixture\share\folder", r"\\fixture\share\folder"),
        ] {
            assert_eq!(
                normalize_selection(Path::new(raw)).as_deref(),
                Some(Path::new(expected))
            );
        }
        for invalid in [
            r"\\.\PhysicalDrive0",
            r"C:\path\..\outside",
            r"C:\path\file.txt:alternate",
            r"C:\path\NUL.txt",
            r"C:relative.txt",
        ] {
            assert!(
                normalize_selection(Path::new(invalid)).is_none(),
                "{invalid}"
            );
        }
    }
}
