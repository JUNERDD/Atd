use crate::app::module_windows::overlays::media::fixed_drive;
use std::{
    fs::{File, OpenOptions},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf},
};
use windows::Win32::{
    Foundation::HWND,
    Storage::FileSystem::{
        FILE_ADD_FILE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
    },
    System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
    UI::{
        Shell::{
            FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS,
            FileOpenDialog, IFileOpenDialog,
        },
        WindowsAndMessaging::{GWLP_USERDATA, GetWindowLongPtrW, GetWindowThreadProcessId},
    },
};

/// Opaque identifiers only. The folder worker never dereferences the renderer HWND's state.
#[derive(Clone, Copy)]
pub(crate) struct FolderOwner {
    handle: usize,
    window: isize,
    thread: u32,
    process: u32,
}

impl FolderOwner {
    pub(crate) fn new(owner: HWND) -> Option<Self> {
        let mut process = 0;
        // SAFETY: Read ordinary Win32 identity metadata on the renderer's verified owner.
        let (thread, window) = unsafe {
            (
                GetWindowThreadProcessId(owner, Some(&mut process)),
                GetWindowLongPtrW(owner, GWLP_USERDATA),
            )
        };
        (process == std::process::id() && thread != 0 && window != 0).then_some(Self {
            handle: owner.0 as usize,
            window,
            thread,
            process,
        })
    }

    fn hwnd(self) -> HWND {
        HWND(self.handle as *mut _)
    }

    pub(crate) fn current(self) -> bool {
        let mut process = 0;
        let hwnd = self.hwnd();
        // SAFETY: Compare identifiers only. Do not access renderer memory from this worker.
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut process)) == self.thread
                && process == self.process
                && GetWindowLongPtrW(hwnd, GWLP_USERDATA) == self.window
        }
    }
}

/// The selected folder and a fresh OS write-access check held through preference commit.
pub(crate) struct WritableFolder {
    path: PathBuf,
    pinned: Vec<File>,
}

impl WritableFolder {
    pub(crate) fn open(path: PathBuf) -> Result<Self, String> {
        const REQUIRED: &str = "Choose a writable folder on a fixed local drive.";
        if !fixed_drive(&path) || path.components().any(|part| part == Component::ParentDir) {
            return Err(REQUIRED.into());
        }
        if path
            .to_str()
            .is_none_or(|text| text.encode_utf16().count() > 4096)
        {
            return Err("The folder path is too long or cannot be displayed.".into());
        }
        let mut chain: Vec<_> = path
            .ancestors()
            .filter(|parent| parent.has_root())
            .collect();
        chain.reverse();
        let mut pinned = Vec::with_capacity(chain.len());
        for component in chain {
            let access = if component == path {
                FILE_READ_ATTRIBUTES.0 | FILE_ADD_FILE.0
            } else {
                FILE_READ_ATTRIBUTES.0
            };
            // Keeping each component open without delete/write sharing protects the validated
            // local path from a rename or reparse-point replacement before the preference commit.
            let directory = OpenOptions::new()
                .access_mode(access)
                .share_mode(FILE_SHARE_READ.0)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
                .open(component)
                .map_err(|_| REQUIRED)?;
            if !is_directory(&directory) {
                return Err(REQUIRED.into());
            }
            pinned.push(directory);
        }
        Ok(Self { path, pinned })
    }

    pub(crate) fn current(&self) -> bool {
        self.pinned.last().is_some_and(is_directory)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

fn is_directory(file: &File) -> bool {
    file.metadata().is_ok_and(|meta| {
        meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0
    })
}

pub(crate) fn choose_folder(
    owner: FolderOwner,
    expired: &dyn Fn() -> bool,
) -> Result<Option<WritableFolder>, String> {
    if expired() || !owner.current() {
        return Ok(None);
    }
    let stopped = || expired() || !owner.current();
    // SAFETY: The caller allocated a dedicated COM STA and retains its own dialog lease.
    let selected = unsafe {
        let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| e.to_string())?;
        let flags = dialog.GetOptions().map_err(|e| e.to_string())?
            | FOS_FORCEFILESYSTEM
            | FOS_PICKFOLDERS
            | FOS_PATHMUSTEXIST
            | FOS_NOCHANGEDIR;
        dialog.SetOptions(flags).map_err(|e| e.to_string())?;
        super::save::show(&dialog, owner.hwnd(), &stopped).map_err(|e| e.to_string())?
    };
    if stopped() {
        return Ok(None);
    }
    selected.map(WritableFolder::open).transpose()
}

#[cfg(test)]
mod tests;
