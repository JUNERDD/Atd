use std::{
    collections::BTreeMap,
    fs, io,
    path::{Component, Path, PathBuf, Prefix},
};

use windows_sys::Win32::{Foundation::HANDLE, Security::PSID};

use crate::{
    acl_lock::Lock,
    acl_object::Object,
    job,
    native::stage,
    policy::{Policy, invalid},
};

struct Root {
    path: PathBuf,
    object: Object,
    write: bool,
}

impl Root {
    fn refresh(&mut self, pin: bool) -> io::Result<()> {
        let object = Object::open(&self.path, self.write, pin)?
            .ok_or_else(|| invalid("sandbox root became a reparse point or linked file"))?;
        if self.object.id() != object.id() {
            return Err(invalid("sandbox root identity changed"));
        }
        self.object = object;
        Ok(())
    }
}

#[path = "acl_journal.rs"]
mod journal;
#[path = "acl_profile.rs"]
mod profile;
pub(crate) use profile::Profile;
#[path = "acl_rollback.rs"]
mod rollback;

pub(crate) fn recover_abandoned() -> io::Result<()> {
    let _transaction = Lock::acquire("tree", None)?;
    let (directory, _pin) = journal::directory()?;
    recover(&directory, &[])
}

fn recover(directory: &Path, requested: &[(PathBuf, bool)]) -> io::Result<()> {
    let grants = journal::recover(directory, requested);
    let profiles = profile::recover(directory);
    let swept = journal::sweep(directory);
    grants.and(profiles).and(swept)
}

pub(crate) struct Grants {
    journal: journal::Journal,
    anchors: Vec<Root>,
    _journal_pin: Object,
    _write_locks: Vec<Lock>,
}

impl Grants {
    pub(crate) fn apply(policy: &Policy, sid: PSID, owner: HANDLE) -> io::Result<Self> {
        let mut roots = BTreeMap::<PathBuf, bool>::new();
        for (paths, write) in [(&policy.read_roots, false), (&policy.write_roots, true)] {
            for path in paths {
                roots.insert(local_path(path)?, write);
            }
        }
        let mut opened = Vec::new();
        for (path, write) in roots {
            let object = match Object::open(&path, write, false) {
                Ok(Some(object)) => object,
                // Protected locations such as Program Files cannot be edited by a standard user.
                // On read-only roots the kernel's existing rules still decide access.
                Err(error) if !write && error.kind() == io::ErrorKind::PermissionDenied => continue,
                Ok(None) if !write => continue,
                Ok(None) => {
                    return Err(invalid(format!(
                        "sandbox root is a reparse point or a multiply linked file: {}",
                        path.display()
                    )));
                }
                Err(error) => return stage(&format!("open {}", path.display()), Err(error)),
            };
            object.ensure_ntfs()?;
            if write && !object.directory() {
                return Err(invalid("sandbox writable roots must be directories"));
            }
            opened.push(Root {
                path,
                object,
                write,
            });
        }
        let mut writable = opened
            .iter()
            .filter(|root| root.write)
            .map(|root| root.object.id())
            .collect::<Vec<_>>();
        writable.sort_unstable();
        writable.dedup();
        let write_locks = writable
            .into_iter()
            .map(|id| Lock::acquire(&id.lock_name(), Some(owner)))
            .collect::<io::Result<Vec<_>>>()?;
        let _transaction = Lock::acquire("tree", Some(owner))?;
        let (directory, journal_pin) = journal::directory()?;
        let requested = opened
            .iter()
            .map(|root| (root.path.clone(), root.write))
            .collect::<Vec<_>>();
        for (n, (path, write)) in requested.iter().enumerate() {
            if overlap(path, &directory) {
                return Err(invalid("sandbox policy overlaps its recovery directory"));
            }
            if requested[..n]
                .iter()
                .any(|(other, owner_write)| *write != *owner_write && overlap(path, other))
            {
                return Err(invalid("overlapping writable and read-only sandbox roots"));
            }
        }
        recover(&directory, &requested)?;
        for root in &mut opened {
            root.refresh(true)?;
        }
        let alive = || {
            if job::parent_alive(owner)? {
                Ok(())
            } else {
                Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "sandbox owner exited during ACL setup",
                ))
            }
        };
        let plan = rollback::Plan::capture(&opened, sid, alive)?;
        // The durable plan binds every edit to its captured NTFS identity. MAXIMUM_ALLOWED
        // directory opens can request DELETE, so release the discovery pins before the edits.
        // Keep a share-all identity handle to each root until we have verified and pinned it
        // again. A replacement or rename during this interval rolls back before worker launch.
        for root in &mut opened {
            root.refresh(false)?;
        }
        let mut grants = Self {
            journal: journal::Journal::begin(&directory, plan)?,
            anchors: opened,
            _journal_pin: journal_pin,
            _write_locks: write_locks,
        };
        grants.journal.plan().grant(sid, alive)?;
        for root in &mut grants.anchors {
            // A writable root stays pinned for the worker lifetime, including its SQLite paths.
            // Read-only sessions can share immutable toolchain directories with other workers.
            root.refresh(root.write)?;
        }
        grants.anchors.retain(|root| root.write);
        Ok(grants)
    }

    pub(crate) fn record_worker(&self, process: HANDLE) -> io::Result<()> {
        self.journal.record_worker(process)
    }

    pub(crate) fn release(&mut self) -> io::Result<()> {
        let _transaction = Lock::acquire("tree", None)?;
        self.journal.wait_for_worker()?;
        // Allow the rollback to reopen the exact root by ID with MAXIMUM_ALLOWED. The worker
        // has exited and the tree transaction still excludes other writable sessions.
        self.anchors.clear();
        self.journal.finish()
    }
}

impl Drop for Grants {
    fn drop(&mut self) {
        if let Err(error) = self.release() {
            eprintln!("atd-sandbox-helper: revoking temporary NTFS access: {error}");
        }
    }
}

fn overlap(left: &Path, right: &Path) -> bool {
    let within = |path: &Path, root: &Path| {
        path.ancestors()
            .any(|ancestor| crate::native::equal_path(ancestor.as_os_str(), root.as_os_str()))
    };
    within(left, right) || within(right, left)
}

fn local_path(path: &Path) -> io::Result<PathBuf> {
    let canonical = fs::canonicalize(path)?;
    match canonical.components().next() {
        Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::VerbatimDisk(_)) => {}
        _ => return Err(invalid("sandbox ACL paths must be on a local NTFS drive")),
    }
    let disk_parts = |path: &Path| {
        let mut parts = path.components();
        let drive = match parts.next() {
            Some(Component::Prefix(prefix)) => match prefix.kind() {
                Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => letter.to_ascii_uppercase(),
                _ => return None,
            },
            _ => return None,
        };
        Some((drive, parts.as_path().as_os_str().to_owned()))
    };
    if disk_parts(path) != disk_parts(&canonical) {
        return Err(invalid(
            "sandbox ACL roots must already be resolved local paths",
        ));
    }
    if canonical.parent().is_none() || canonical.components().any(|component| {
        matches!(component, Component::Normal(name) if name.to_string_lossy().contains(':'))
    }) {
        return Err(invalid("sandbox roots cannot be drives or alternate data streams"));
    }
    Ok(canonical)
}

fn visit(
    directory: &Path,
    write: bool,
    callback: &mut impl FnMut(&Path, &Object) -> io::Result<()>,
) -> io::Result<()> {
    let mut stack = vec![(fs::read_dir(directory)?, None)];
    while let Some((entries, _pin)) = stack.last_mut() {
        let Some(entry) = entries.next() else {
            stack.pop();
            continue;
        };
        let path = entry?.path();
        match Object::open(&path, write, true) {
            Ok(Some(object)) => {
                callback(&path, &object)?;
                if object.directory() {
                    // Hold the directory open without delete sharing while resolving its children.
                    stack.push((fs::read_dir(&path)?, Some(object)));
                }
            }
            Ok(None) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return stage(&format!("inspect {}", path.display()), Err(error)),
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "acl_recovery_tests.rs"]
mod tests;
