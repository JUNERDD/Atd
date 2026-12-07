use super::Failure;
use std::{
    fs::{File, OpenOptions},
    path::{Component, Path, PathBuf},
};

pub(super) struct Directory {
    path: PathBuf,
    #[cfg(windows)]
    _ancestors: Vec<File>,
}

impl Directory {
    pub(super) fn open(path: &Path) -> Result<Self, Failure> {
        if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
            return Err(Failure::Destination);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows::Win32::Storage::FileSystem::{
                FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
            };

            if !crate::app::module_windows::overlays::media::fixed_drive(path) {
                return Err(Failure::Destination);
            }
            let mut prefixes: Vec<_> = path
                .ancestors()
                .filter(|ancestor| ancestor.has_root())
                .collect();
            prefixes.reverse();
            let mut ancestors = Vec::with_capacity(prefixes.len());
            for folder in prefixes {
                // Inspect each component without traversing it as a junction or symlink.
                // Holding the handles without FILE_SHARE_DELETE prevents replacing a
                // verified directory during staging or the final same-volume rename.
                let directory = OpenOptions::new()
                    .read(true)
                    .share_mode(FILE_SHARE_READ.0)
                    .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
                    .open(folder)
                    .map_err(|_| Failure::Destination)?;
                if !regular(&directory, true) {
                    return Err(Failure::Destination);
                }
                ancestors.push(directory);
            }
            let canonical = path.canonicalize().map_err(|_| Failure::Destination)?;
            if !crate::app::module_windows::overlays::media::fixed_drive(&canonical) {
                return Err(Failure::Destination);
            }
            Ok(Self {
                path: canonical,
                _ancestors: ancestors,
            })
        }
        #[cfg(not(windows))]
        {
            if !path.is_dir() {
                return Err(Failure::Destination);
            }
            let path = path.canonicalize().map_err(|_| Failure::Destination)?;
            Ok(Self { path })
        }
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }
}

pub(super) fn stage(folder: &Path) -> std::io::Result<tempfile::NamedTempFile> {
    tempfile::Builder::new()
        .prefix(".atd-save-")
        .make_in(folder, |path| {
            let mut options = OpenOptions::new();
            options.create_new(true).read(true).write(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                use windows::Win32::Storage::FileSystem::FILE_SHARE_DELETE;

                // Keep uncommitted pixels inaccessible to other readers of this folder.
                // Rename and cancellation cleanup still need the delete share.
                options.share_mode(FILE_SHARE_DELETE.0);
            }
            options.open(path)
        })
}

pub(in super::super) fn open_source(path: &Path) -> Result<File, Failure> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ,
        };

        options
            .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_DELETE.0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    }
    let source = options.open(path).map_err(|_| Failure::Io)?;
    if !regular(&source, false) {
        return Err(Failure::Io);
    }
    Ok(source)
}

fn regular(file: &File, directory: bool) -> bool {
    file.metadata().is_ok_and(|meta| {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                return false;
            }
        }
        if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        }
    })
}
