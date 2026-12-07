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
    Foundation::{ERROR_DIR_NOT_EMPTY, ERROR_INVALID_PARAMETER, ERROR_SHARING_VIOLATION, HANDLE},
    Storage::FileSystem::{
        DELETE, FILE_DISPOSITION_FLAG_DELETE, FILE_DISPOSITION_FLAG_POSIX_SEMANTICS,
        FILE_DISPOSITION_INFO_EX, FILE_LIST_DIRECTORY, FILE_READ_DATA, FILE_SHARE_READ,
        FILE_SHARE_WRITE, FileDispositionInfoEx, SetFileInformationByHandle,
    },
    System::Threading::{GetProcessId, PROCESS_SYNCHRONIZE},
};

use super::{directory_pin, is_id, open, verify};
use crate::{
    job::parent_alive,
    native::{check, creation_time, open_process, parent_with_access},
    policy::invalid,
    storage::create_launch_directory,
};

const BASE: &str = "atd-sandbox-launches-v1";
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

#[derive(Clone, Copy)]
pub(super) struct LaunchOwner {
    pid: u32,
    created: u64,
}

impl LaunchOwner {
    pub(super) fn read(handle: HANDLE) -> io::Result<Self> {
        // SAFETY: The process handle has query rights and stays open for the call.
        let pid = unsafe { GetProcessId(handle) };
        if pid == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            pid,
            created: creation_time(handle)?,
        })
    }

    fn parse(stamp: &str, separator: char) -> Option<Self> {
        fn decimal<T: std::str::FromStr>(field: &str) -> Option<T> {
            if field.starts_with('0') || !field.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            field.parse().ok()
        }
        let (pid, created) = stamp.split_once(separator)?;
        Some(Self {
            pid: decimal(pid)?,
            created: decimal(created)?,
        })
    }

    fn alive(self) -> io::Result<bool> {
        match open_process(self.pid, PROCESS_SYNCHRONIZE) {
            Ok(process) => {
                let handle = process.as_raw_handle();
                Ok(creation_time(handle)? == self.created && parent_alive(handle)?)
            }
            Err(error) if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) => Ok(false),
            Err(error) => Err(error),
        }
    }
}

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
                if !owner.alive()? {
                    self.reap_owner(path)?;
                }
            } else if launch_name(name) {
                self.reap_legacy(path)?;
            }
            Ok(())
        })
    }

    fn reap_owner(&self, owner: &Path) -> io::Result<()> {
        if let Some(pin) = optional(directory_pin(owner))? {
            let scanned = visit(owner, |name, capsule| {
                if launch_name(name) {
                    remove_capsule(capsule)?;
                }
                Ok(())
            });
            drop(pin);
            scanned?;
            try_remove_empty_owner(owner)?;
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

fn id_name(id: &OsStr) -> io::Result<String> {
    let id = id
        .to_str()
        .filter(|id| is_id(id))
        .ok_or_else(|| invalid("invalid sandbox launch ID"))?;
    Ok(format!("launch-{id}"))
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

pub(crate) fn prepare(id: &OsStr) -> io::Result<()> {
    let name = id_name(id)?;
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
    let capsule = owner.join(name);
    create_launch_directory(&capsule, true)?;
    directory_pin(&capsule).map(drop)
}

pub(crate) fn release(id: &OsStr) -> io::Result<()> {
    let name = id_name(id)?;
    let service = parent_with_access(PROCESS_SYNCHRONIZE)?;
    let registry = Registry::open(false)?;
    let owner = registry.owner_path(LaunchOwner::read(service.as_raw_handle())?);
    let Some(_owner) = optional(directory_pin(&owner))? else {
        return Ok(());
    };
    let capsule = owner.join(name);
    retry_busy(|| remove_capsule(&capsule))
}

pub(crate) fn recover() -> io::Result<()> {
    if let Some(registry) = optional(Registry::open(false))? {
        registry.scavenge()?;
    }
    Ok(())
}

pub(crate) fn reap(id: &str, service: HANDLE) -> io::Result<()> {
    if parent_alive(service)? {
        return Ok(());
    }
    let registry = Registry::open(false)?;
    let owner = registry.owner_path(LaunchOwner::read(service)?);
    let capsule = owner.join(id_name(OsStr::new(id))?);
    retry_busy(|| {
        if let Some(_owner) = optional(directory_pin(&owner))? {
            remove_capsule(&capsule)?;
        }
        try_remove_empty_owner(&owner)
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
