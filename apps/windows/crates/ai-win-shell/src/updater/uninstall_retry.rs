use super::{authenticode, physical, uninstall_arp::Snapshot};
use std::{
    fs::{self, File, OpenOptions},
    os::windows::{fs::MetadataExt, io::AsRawHandle},
    path::{Path, PathBuf},
};
use windows::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, GetFileInformationByHandle,
    },
};

const FILES: &[&str] = &[
    "Update.exe",
    "current/Atd.exe",
    "current/atd-install-integration.exe",
    "current/atd-chrome-host.exe",
    "current/sq.version",
];

#[derive(PartialEq, Eq)]
struct FileId(u32, u32, u32);
fn file_id(directory: &File) -> Result<FileId, String> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: The directory stays open; Windows writes the installed directory's volume and ID.
    unsafe { GetFileInformationByHandle(HANDLE(directory.as_raw_handle()), &mut info) }
        .map_err(|error| error.to_string())?;
    Ok(FileId(
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

pub(super) struct Retry {
    original_root: FileId,
    saved: tempfile::TempDir,
    registry: Snapshot,
}

impl Retry {
    pub(super) fn new(root: &Path, directory: &File, pin: &str) -> Result<Self, String> {
        let parent = root.parent().ok_or("Missing Atd installer parent.")?;
        let saved = tempfile::Builder::new()
            .prefix(".atd-uninstall-")
            .tempdir_in(parent)
            .map_err(|error| error.to_string())?;
        let registry = Snapshot::capture(root, pin)?;
        for name in FILES {
            let path = root.join(name);
            let mut original = authenticode::hold(&path)?;
            physical::identity(&path, &original, false)?;
            if name.ends_with(".exe") {
                authenticode::product(&path, &original, pin)?;
            }
            let mut backup = File::create(
                saved
                    .path()
                    .join(path.file_name().ok_or("Missing app filename.")?),
            )
            .map_err(|error| error.to_string())?;
            std::io::copy(&mut original, &mut backup).map_err(|error| error.to_string())?;
        }
        Ok(Self {
            original_root: file_id(directory)?,
            saved,
            registry,
        })
    }

    pub(super) fn scratch(&self) -> &Path {
        self.saved.path()
    }

    /// Velopack deletes ARP and files independently. Restore only the same incomplete install's
    /// signed retry entrance and the minimal manifest it needs; never recreate a disappeared root.
    pub(super) fn restore(&self, root: &Path) -> Result<(), String> {
        if !present(root)? {
            return Ok(());
        }
        let held_root = physical::directories(root)?;
        if file_id(
            held_root
                .last()
                .ok_or("Missing install directory binding.")?,
        )? != self.original_root
        {
            return Err("A different installation now occupies the uninstall path.".into());
        }
        self.registry.confirm_remaining()?;
        let current = root.join("current");
        if !present(&current)? {
            fs::create_dir(&current).map_err(|error| error.to_string())?;
        }
        let _current = physical::directory(&current)?;
        for name in FILES {
            self.restore_file(root.join(name))?;
        }
        self.registry.restore()?;
        super::install_owner::check(true)
    }

    pub(super) fn remove_empty(&self, root: &Path) -> Result<(), String> {
        if present(root)? {
            let mut directories = physical::directories(root)?;
            let dir = directories
                .pop()
                .ok_or("Missing install directory binding.")?;
            if file_id(&dir)? != self.original_root {
                return Err("A different installation now occupies the uninstall path.".into());
            }
            // Keep the known-folder ancestry anchored through the empty-directory removal.
            drop(dir);
            fs::remove_dir(root)
                .map_err(|error| format!("Velopack left files in the Atd installation: {error}"))?;
        }
        Ok(())
    }

    fn restore_file(&self, destination: PathBuf) -> Result<(), String> {
        let name = destination.file_name().ok_or("Missing app filename.")?;
        let mut backup =
            File::open(self.saved.path().join(name)).map_err(|error| error.to_string())?;
        if present(&destination)? {
            let mut installed = authenticode::hold(&destination)?;
            physical::identity(&destination, &installed, false)?;
            if authenticode::sha256(&mut installed)? != authenticode::sha256(&mut backup)? {
                return Err(format!("An unexpected file appeared at {destination:?}."));
            }
            return Ok(());
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .map_err(|error| error.to_string())?;
        std::io::copy(&mut backup, &mut file)
            .and_then(|_| file.sync_all())
            .map_err(|error| error.to_string())
    }
}

pub(super) fn present(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 => {
            Err(format!("Unexpected redirected uninstall path: {path:?}."))
        }
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}
