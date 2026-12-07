use std::{
    fs::{File, OpenOptions},
    io,
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, Prefix},
};
use windows::{
    Win32::Storage::FileSystem::{
        FILE_ADD_FILE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, GetDriveTypeW,
    },
    core::HSTRING,
};

const DRIVE_FIXED: u32 = 3;

/// Returns `true` only when `path` is an absolute local disk path on a `DRIVE_FIXED` volume.
/// UNC roots, remote shares, relative paths, and removable media return `false`.
pub(crate) fn is_fixed_drive(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let disk = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) if path.is_absolute() => letter,
        _ => return false,
    };
    let root = HSTRING::from(format!("{}:\\", char::from(disk)));
    // SAFETY: The query receives a NUL-terminated local drive-root string validated above.
    unsafe { GetDriveTypeW(&root) == DRIVE_FIXED }
}

pub(crate) fn is_regular_directory(file: &File) -> bool {
    file.metadata().is_ok_and(|meta| {
        meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0
    })
}

/// Pins every directory component along `path` on a fixed local drive without following
/// reparse points or allowing delete/write sharing while the returned handles remain open.
/// When `require_add_file` is `true`, the leaf handle also requires `FILE_ADD_FILE` access.
pub(crate) fn open_pinned_dir(path: &Path, require_add_file: bool) -> io::Result<Vec<File>> {
    if !is_fixed_drive(path) || path.components().any(|part| part == Component::ParentDir) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Path must be an absolute directory on a fixed local drive.",
        ));
    }
    let mut chain: Vec<_> = path
        .ancestors()
        .filter(|ancestor| ancestor.has_root())
        .collect();
    chain.reverse();
    let mut pinned = Vec::with_capacity(chain.len());
    for component in chain {
        let mut options = OpenOptions::new();
        if require_add_file {
            let access = if component == path {
                FILE_READ_ATTRIBUTES.0 | FILE_ADD_FILE.0
            } else {
                FILE_READ_ATTRIBUTES.0
            };
            options.access_mode(access);
        } else {
            options.read(true);
        }
        let directory = options
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(component)?;
        if !is_regular_directory(&directory) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Directory component is not a regular local folder.",
            ));
        }
        pinned.push(directory);
    }
    Ok(pinned)
}
