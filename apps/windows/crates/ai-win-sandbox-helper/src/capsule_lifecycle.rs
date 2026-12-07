use std::{
    ffi::OsStr,
    fs::{self, File},
    io::{self, Read},
    os::windows::io::AsRawHandle,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{ERROR_DIR_NOT_EMPTY, ERROR_SHARING_VIOLATION, HANDLE},
    Storage::FileSystem::{
        DELETE, FILE_DISPOSITION_FLAG_DELETE, FILE_DISPOSITION_FLAG_POSIX_SEMANTICS,
        FILE_DISPOSITION_INFO_EX, FILE_LIST_DIRECTORY, FILE_READ_DATA, FILE_SHARE_READ,
        FILE_SHARE_WRITE, FileDispositionInfoEx, SetFileInformationByHandle,
    },
    System::Threading::PROCESS_SYNCHRONIZE,
};

use super::{create_file, directory_pin, is_id, open, owner::LaunchOwner, verify};
use crate::{
    job::parent_alive,
    native::{check, parent_with_access},
    policy::invalid,
    storage::create_launch_directory,
};

const BASE: &str = "atd-sandbox-launches-v1";
const RELEASED: &str = "released-";
const SHARE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE;
const FILES: &[&str] = &[
    "policy.json",
    "ipc.key",
    "stdout",
    "stderr",
    "control",
    "guardian.started",
    "guardian.done",
    "spool.owner", // Keep legacy ownership evidence until all other files have been deleted.
];

pub(super) struct Registry {
    pub(super) base: PathBuf,
    _pin: File,
}

impl Registry {
    pub(super) fn open(create: bool) -> io::Result<Self> {
        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or_else(|| invalid("the Windows sandbox requires absolute LOCALAPPDATA"))?;
        let base = fs::canonicalize(local)?.join(BASE);
        if create {
            create_launch_directory(&base, false)?;
        }
        let pin = directory_pin(&base)?;
        Ok(Self { base, _pin: pin })
    }

    pub(super) fn owner_path(&self, owner: LaunchOwner) -> PathBuf {
        self.base
            .join(format!("owner-{}-{}", owner.pid, owner.created))
    }

    fn scavenge(&self) -> io::Result<()> {
        visit(&self.base, |name, path| {
            if let Some(owner) = name
                .strip_prefix("owner-")
                .and_then(|stamp| LaunchOwner::parse(stamp, '-'))
            {
                self.reap_owner(path, owner.alive()?)?;
            } else if launch_name(name) {
                self.reap_legacy(path)?;
            }
            Ok(())
        })
    }

    fn reap_owner(&self, owner: &Path, live: bool) -> io::Result<()> {
        if let Some(pin) = optional(directory_pin(owner))? {
            let scanned = visit(owner, |name, capsule| {
                if let Some(id) = name.strip_prefix(RELEASED).filter(|id| is_id(id)) {
                    reap_released(owner, id)?;
                } else if !live && launch_name(name) {
                    remove_capsule(capsule)?;
                }
                Ok(())
            });
            drop(pin);
            scanned?;
            if !live {
                try_remove_empty_owner(owner)?;
            }
        }
        Ok(())
    }

    fn reap_legacy(&self, path: &Path) -> io::Result<()> {
        if let Some(directory) = optional(open_removable(path, true))? {
            // Older helpers published directly under the base. Only a successfully initialized
            // spool has an authenticated process stamp; preserve entries without that evidence.
            if let Some(mut record) =
                optional(open(&path.join("spool.owner"), FILE_READ_DATA, SHARE))?
            {
                verify(&record, false)?;
                let mut stamp = String::new();
                (&mut record).take(64).read_to_string(&mut stamp)?;
                drop(record);
                if let Some(owner) = LaunchOwner::parse(&stamp, ':')
                    && !owner.alive()?
                {
                    delete_capsule(path, &directory)?;
                }
            }
        }
        Ok(())
    }
}

fn launch_name(name: &str) -> bool {
    name.strip_prefix("launch-").is_some_and(is_id)
}

fn launch_id(id: &OsStr) -> io::Result<&str> {
    id.to_str()
        .filter(|id| is_id(id))
        .ok_or_else(|| invalid("invalid sandbox launch ID"))
}

fn optional<T>(outcome: io::Result<T>) -> io::Result<Option<T>> {
    match outcome {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn busy(error: &io::Error) -> bool {
    error.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32)
}

fn visit(
    directory: &Path,
    mut operation: impl FnMut(&str, &Path) -> io::Result<()>,
) -> io::Result<()> {
    let mut first_error = None;
    for entry in fs::read_dir(directory)? {
        let result = entry.and_then(|entry| {
            entry
                .file_name()
                .to_str()
                .map_or(Ok(()), |name| operation(name, &entry.path()))
        });
        if let Err(error) = result
            && !busy(&error)
            && error.kind() != io::ErrorKind::NotFound
        {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

fn open_removable(path: &Path, directory: bool) -> io::Result<File> {
    let access = if directory {
        FILE_LIST_DIRECTORY
    } else {
        FILE_READ_DATA
    };
    let file = open(path, DELETE | access, SHARE)?;
    verify(&file, directory)?;
    Ok(file)
}

fn remove_link(file: &File) -> io::Result<()> {
    let disposition = FILE_DISPOSITION_INFO_EX {
        Flags: FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS,
    };
    // SAFETY: The checked handle refers to the exact entry, with DELETE access and no delete sharing.
    check(unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfoEx,
            std::ptr::from_ref(&disposition).cast(),
            size_of_val(&disposition) as u32,
        )
    })
}

fn try_remove_empty_owner(owner: &Path) -> io::Result<()> {
    match optional(open_removable(owner, true)) {
        Ok(Some(directory)) => match remove_link(&directory) {
            Err(error) if error.raw_os_error() == Some(ERROR_DIR_NOT_EMPTY as i32) => Ok(()),
            outcome => outcome,
        },
        Ok(None) => Ok(()),
        Err(error) if busy(&error) => Ok(()), // A sibling guardian still holds its owner pin.
        Err(error) => Err(error),
    }
}

fn delete_capsule(path: &Path, directory: &File) -> io::Result<()> {
    let mut files = Vec::new();
    // Validate the full flat tree before deleting anything. Unknown entries and reparse points
    // are never traversed. A multi-linked file can belong to a tree outside this registry.
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let name = entry.file_name();
        let order = FILES
            .iter()
            .position(|value| name == *value)
            .ok_or_else(|| invalid("unexpected entry in private sandbox launch capsule"))?;
        if let Some(file) = optional(open_removable(&entry.path(), false))? {
            files.push((order, file));
        }
    }
    files.sort_unstable_by_key(|(order, _)| *order);
    for (_, file) in files {
        remove_link(&file)?;
    }
    remove_link(directory)
}

fn remove_capsule(path: &Path) -> io::Result<()> {
    if let Some(directory) = optional(open_removable(path, true))? {
        delete_capsule(path, &directory)?;
    }
    Ok(())
}

// Keep the release receipt beside the capsule, so deleting any subset of the capsule's
// files cannot erase the service's decision to release it.
fn record_release(owner: &Path, id: &str) -> io::Result<()> {
    match create_file(&owner.join(format!("{RELEASED}{id}"))) {
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error),
    }
}

fn reap_released(owner: &Path, id: &str) -> io::Result<()> {
    let receipt = owner.join(format!("{RELEASED}{id}"));
    if let Some(record) = optional(open_removable(&receipt, false))? {
        remove_capsule(&owner.join(format!("launch-{id}")))?;
        remove_link(&record)?;
    }
    Ok(())
}

pub(crate) fn prepare(id: &OsStr) -> io::Result<()> {
    let id = launch_id(id)?;
    let service = parent_with_access(PROCESS_SYNCHRONIZE)?;
    let registry = Registry::open(true)?;
    if let Err(error) = registry.scavenge() {
        eprintln!("atd-sandbox-helper: could not recover every abandoned launch: {error}");
    }
    let owner = registry.owner_path(LaunchOwner::read(service.as_raw_handle())?);
    create_launch_directory(&owner, false)?;
    let _owner = directory_pin(&owner)?;
    if !parent_alive(service.as_raw_handle())? {
        return Err(invalid("sandbox capsule owner has exited"));
    }
    let capsule = owner.join(format!("launch-{id}"));
    create_launch_directory(&capsule, true)?;
    directory_pin(&capsule).map(drop)
}

pub(crate) fn release(id: &OsStr) -> io::Result<()> {
    let id = launch_id(id)?;
    let service = parent_with_access(PROCESS_SYNCHRONIZE)?;
    let registry = Registry::open(false)?;
    let owner = registry.owner_path(LaunchOwner::read(service.as_raw_handle())?);
    let Some(_owner) = optional(directory_pin(&owner))? else {
        return Ok(());
    };
    record_release(&owner, id)?;
    match retry_busy(|| reap_released(&owner, id)) {
        // A still-active guardian will retry the exact capsule when it drops its pin.
        Err(error) if busy(&error) => Ok(()),
        outcome => outcome,
    }
}

pub(crate) fn recover() -> io::Result<()> {
    if let Some(registry) = optional(Registry::open(false))? {
        registry.scavenge()?;
    }
    Ok(())
}

pub(crate) fn reap(id: &str, service: HANDLE) -> io::Result<()> {
    let id = launch_id(OsStr::new(id))?;
    let registry = Registry::open(false)?;
    let owner = registry.owner_path(LaunchOwner::read(service)?);
    retry_busy(|| {
        let live = parent_alive(service)?;
        if let Some(_owner) = optional(directory_pin(&owner))? {
            if !live {
                remove_capsule(&owner.join(format!("launch-{id}")))?;
            }
            reap_released(&owner, id)?;
        }
        if !live {
            try_remove_empty_owner(&owner)?;
        }
        Ok(())
    })
}

fn retry_busy(mut operation: impl FnMut() -> io::Result<()>) -> io::Result<()> {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match operation() {
            Err(error) if busy(&error) && Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(25));
            }
            outcome => return outcome,
        }
    }
}

#[cfg(test)]
#[path = "capsule_lifecycle_tests.rs"]
mod tests;
