use super::{Root, rollback::Plan, shared};
use crate::{
    acl_lock::Lock,
    acl_object::Object,
    appcontainer::random_id,
    capsule,
    native::{check, owned, wide},
    policy::invalid,
    storage,
};
use serde::{Deserialize, Serialize};
use std::os::windows::io::AsRawHandle;
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, BufReader, BufWriter, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
use windows_sys::Win32::{
    Foundation::{
        ERROR_INVALID_PARAMETER, ERROR_SHARING_VIOLATION, FILETIME, HANDLE, WAIT_OBJECT_0,
    },
    Storage::FileSystem::{MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW},
    System::Threading::{
        GetProcessId, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_SYNCHRONIZE, WaitForSingleObject,
    },
};

pub(super) struct Journal {
    base: PathBuf,
    lease: Option<File>,
    plan: Plan,
}

pub(super) fn directory() -> io::Result<(PathBuf, Object)> {
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| invalid("LOCALAPPDATA is required for NTFS sandbox recovery"))?;
    let dir = fs::canonicalize(local)?.join("atd-sandbox-recovery-v1");
    let pin = match Object::open(&dir, false, true) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            storage::run(
                OsStr::new("storage-private-dir"),
                &[dir.as_os_str().to_owned()],
            )?;
            Object::open(&dir, false, true)?
        }
        existing => existing?,
    }
    .ok_or_else(|| invalid("invalid sandbox recovery directory"))?;
    pin.ensure_private_directory()?;
    pin.ensure_ntfs()?;
    Ok((dir, pin))
}

pub(super) fn publish(file: &Path, value: &impl Serialize) -> io::Result<()> {
    write_record(file, value, false)
}

pub(super) fn write_record(file: &Path, value: &impl Serialize, replace: bool) -> io::Result<()> {
    let temporary = file.with_extension(format!("{}.tmp", random_id()?));
    let result = (|| {
        let handle = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        let mut output = BufWriter::new(handle);
        serde_json::to_writer(&mut output, value)?;
        output.flush()?;
        output.get_ref().sync_all()?;
        drop(output);
        // SAFETY: both canonical paths have live NUL-terminated storage. Replacement, when requested, publishes the entire next revision at once.
        check(unsafe {
            MoveFileExW(
                wide(&temporary).as_ptr(),
                wide(file).as_ptr(),
                MOVEFILE_WRITE_THROUGH
                    | if replace {
                        MOVEFILE_REPLACE_EXISTING
                    } else {
                        0
                    },
            )
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

pub(super) fn remove(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub(super) fn lease(base: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT)
        .open(base.with_extension("lease"))?;
    capsule::verify(&file, false)?;
    Ok(file)
}

impl Journal {
    pub(super) fn begin(directory: &Path, plan: Plan) -> io::Result<Self> {
        let base = directory.join(random_id()?);
        let lease = lease(&base)?;
        publish(&base.with_extension("json"), &plan)?;
        Ok(Self {
            base,
            lease: Some(lease),
            plan,
        })
    }

    pub(super) fn extend(
        &mut self,
        mut snapshot: Plan,
        sid: windows_sys::Win32::Security::PSID,
        alive: impl Fn() -> io::Result<()>,
    ) -> io::Result<()> {
        snapshot.entries.retain(|entry| !entry.covered);
        self.plan.entries.extend(snapshot.entries.iter().cloned());
        write_record(&self.base.with_extension("json"), &self.plan, true)?;
        snapshot.grant(self.base.parent().unwrap(), sid, alive)
    }

    pub(super) fn plan(&self) -> &Plan {
        &self.plan
    }

    pub(super) fn record_worker(&self, process: HANDLE) -> io::Result<()> {
        record_worker(&self.base, process)
    }

    pub(super) fn finish(&mut self) -> io::Result<()> {
        if self.lease.is_none() {
            return Ok(());
        }
        wait_for_worker(&self.base)?;
        shared::release(&self.base, &self.plan)?;
        // The main record remains authoritative until restoration and worker exit are complete.
        remove(&self.base.with_extension("json"))?;
        remove(&self.base.with_extension("worker"))?;
        drop(self.lease.take());
        remove(&self.base.with_extension("lease"))?;
        shared::sweep(self.base.parent().unwrap())
    }
}

#[derive(Serialize, Deserialize)]
struct Worker {
    pid: u32,
    created: u64,
}

impl Worker {
    fn read(process: HANDLE) -> io::Result<Self> {
        let mut created = FILETIME::default();
        let mut exit = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        // SAFETY: process is a live handle, with query access, and all outputs are writable.
        check(unsafe {
            GetProcessTimes(process, &mut created, &mut exit, &mut kernel, &mut user)
        })?;
        // SAFETY: the retained handle identifies this process incarnation.
        let pid = unsafe { GetProcessId(process) };
        Ok(Self {
            pid,
            created: (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime),
        })
    }
}

pub(super) fn read_record(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ)
        .custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    capsule::verify(&file, false)?;
    Ok(file)
}

pub(super) fn record_worker(base: &Path, process: HANDLE) -> io::Result<()> {
    let _transaction = Lock::acquire("tree", None)?;
    publish(&base.with_extension("worker"), &Worker::read(process)?)
}

pub(super) fn wait_for_worker(base: &Path) -> io::Result<()> {
    let file = match read_record(&base.with_extension("worker")) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()), // never resumed
        Err(error) => return Err(error),
    };
    let worker: Worker = serde_json::from_reader(file)?;
    // SAFETY: OpenProcess returns a new owned handle or a Win32 error for an absent PID.
    let handle = match owned(unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            worker.pid,
        )
    }) {
        Ok(handle) => handle,
        Err(error) if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) => return Ok(()),
        Err(error) => return Err(error),
    };
    if Worker::read(handle.as_raw_handle())?.created != worker.created {
        return Ok(());
    }
    // SAFETY: the waitable handle remains open. A dead guardian's job may be completing termination.
    if unsafe { WaitForSingleObject(handle.as_raw_handle(), 5000) } != WAIT_OBJECT_0 {
        return Err(io::Error::other(
            "sandbox worker is still active during ACL recovery",
        ));
    }
    Ok(())
}

pub(super) fn for_records(
    directory: &Path,
    extension: &str,
    mut process: impl FnMut(PathBuf) -> io::Result<()>,
) -> io::Result<()> {
    let mut first = None;
    for entry in fs::read_dir(directory)? {
        let result = (|| {
            let entry = entry?;
            let path = entry.path();
            if path.extension() != Some(OsStr::new(extension)) {
                return Ok(());
            }
            if !entry.file_type()?.is_file() {
                return Err(invalid("unexpected sandbox recovery record type"));
            }
            process(path)
        })();
        if let Err(error) = result {
            first.get_or_insert(error);
        }
    }
    first.map_or(Ok(()), Err)
}

/// The tree mutex serializes setup and rollback. Kernel share locks distinguish an active
/// guardian (including one still starting a suspended worker) from a dead one.
pub(super) fn recover(directory: &Path, requested: &[Root]) -> io::Result<()> {
    for_records(directory, "json", |path| {
        let base = path.with_extension("");
        let read_plan = || -> io::Result<Plan> {
            Ok(serde_json::from_reader(BufReader::new(read_record(
                &path,
            )?))?)
        };
        let handle = match lease(&base) {
            Ok(handle) => handle,
            Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32) => {
                if !requested.is_empty() && read_plan()?.conflicts(requested) {
                    return Err(invalid(
                        "another sandbox owns an overlapping writable directory",
                    ));
                }
                return Ok(());
            }
            Err(error) => return Err(error),
        };
        Journal {
            base,
            lease: Some(handle),
            plan: read_plan()?,
        }
        .finish()
    })
}

// Incomplete metadata publications never grant authority. Remove only our own exact auxiliary
// filenames under the private directory, while all publishers are excluded by the tree mutex.
pub(super) fn sweep(directory: &Path) -> io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(OsStr::to_str) else {
            continue;
        };
        let mut parts = name.split('.');
        let Some(stem) = parts.next() else {
            continue;
        };
        let id = stem.strip_prefix("profile-").unwrap_or(stem);
        if !crate::capsule::is_id(id) {
            continue;
        }
        let Some(suffix) = parts.next() else {
            continue;
        };
        let tail = parts.next();
        let stale =
            if crate::capsule::is_id(suffix) && tail == Some("tmp") && parts.next().is_none() {
                true
            } else if tail.is_none() && matches!(suffix, "worker" | "owned" | "lease") {
                let authority = if stem.starts_with("profile-") {
                    "profile"
                } else {
                    "json"
                };
                !path.with_extension(authority).try_exists()?
            } else {
                false
            };
        if stale {
            drop(read_record(&path)?);
            remove(&path)?;
        }
    }
    shared::sweep(directory)
}
