use super::physical;
use std::{
    fs::{File, OpenOptions},
    io::{self, Write},
    mem::offset_of,
    os::windows::{
        fs::OpenOptionsExt,
        io::{AsHandle, AsRawHandle},
    },
    path::Path,
};
use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::*};

pub fn create(dir: &Path) -> io::Result<File> {
    OpenOptions::new()
        .create_new(true)
        .access_mode((FILE_GENERIC_WRITE | FILE_READ_ATTRIBUTES | DELETE).0)
        .write(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(dir.join("result.pending"))
}

pub(super) fn receive(observer: &Path) -> Result<(File, Vec<File>), String> {
    let dir = observer
        .parent()
        .ok_or("Missing update result directory.")?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    check_directory(&dir)?;
    let anchors = physical::directories(&dir)?;
    let output = File::from(
        io::stdout()
            .as_handle()
            .try_clone_to_owned()
            .map_err(|e| e.to_string())?,
    );
    physical::identity(&dir.join("result.pending"), &output, false)?;
    Ok((output, anchors))
}

pub(super) fn publish(
    mut file: File,
    dir: &File,
    report: &serde_json::Value,
) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(report).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    file.write_all(&bytes)
        .and_then(|()| file.sync_all())
        .map_err(|e| e.to_string())?;
    let name: Vec<_> = "result.json".encode_utf16().collect();
    let size = offset_of!(FILE_RENAME_INFO, FileName) + (name.len() + 1) * 2;
    let mut data = vec![0usize; size.div_ceil(size_of::<usize>())];
    // SAFETY: The aligned, zeroed buffer includes the variable WCHAR array and terminator.
    // Rename this held output object only, relative to its still-held verified directory.
    unsafe {
        let info = data.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        (*info).RootDirectory = HANDLE(dir.as_raw_handle());
        (*info).FileNameLength = (2 * name.len()) as u32;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            (&raw mut (*info).FileName).cast::<u16>(),
            name.len(),
        );
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileRenameInfo,
            info.cast(),
            size as u32,
        )
    }
    .map_err(|e| e.to_string())
}
pub(super) fn check_directory(dir: &Path) -> Result<(), String> {
    let temp = std::env::temp_dir()
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if dir.parent() != Some(temp.as_path())
        || !dir
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|s| s.starts_with("Atd-update-result-"))
    {
        return Err("Unexpected update result directory.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn publishes_one_complete_terminal_record_by_held_handle() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().canonicalize().unwrap();
        let anchor = physical::directory(&path).unwrap();
        let out = create(&path).unwrap();
        assert!(!path.join("result.json").exists());
        publish(
            out,
            &anchor,
            &serde_json::json!({"sdkExit":7,"status":"failed"}),
        )
        .unwrap();
        assert!(!path.join("result.pending").exists());
        assert_eq!(
            std::fs::read_to_string(path.join("result.json")).unwrap(),
            "{\"sdkExit\":7,\"status\":\"failed\"}\n"
        );
    }
}
