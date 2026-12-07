use std::fs::OpenOptions;
use std::os::windows::fs::OpenOptionsExt;

use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

use super::*;

#[test]
fn pinned_runtime_path_releases_directory_rename_only_after_drop() -> io::Result<()> {
    let temp = tempfile::tempdir()?;
    let parent = fs::canonicalize(temp.path())?;
    let data = parent.join("data");
    let renamed = parent.join("renamed");
    fs::create_dir(&data)?;

    let mut paths = data.ancestors().collect::<Vec<_>>();
    paths.reverse();
    let identities = paths
        .into_iter()
        .map(|part| {
            let file = OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(part)?;
            let Id(serial, file_id) = inspect(&file, part, true)?;
            Ok(Some((serial, file_id.to_string())))
        })
        .collect::<io::Result<Vec<_>>>()?;
    let source = RuntimePath {
        path: data.clone(),
        identities,
    };
    let pins = pin_path(Some(&source), &source.path, true, false)?;
    assert!(fs::rename(&data, &renamed).is_err());
    drop(pins);
    fs::rename(&data, &renamed)
}
