#[cfg(windows)]
use std::{
    collections::BTreeMap,
    fs, io,
    path::{Component, Path, PathBuf, Prefix},
};

#[cfg(windows)]
use windows_sys::Win32::{Foundation::HANDLE, Security::PSID};

#[cfg(windows)]
use crate::{
    job,
    native::stage,
    policy::{Policy, invalid},
};
#[cfg(windows)]
use lock::Lock;
#[cfg(windows)]
use object::Object;

#[cfg(any(windows, test))]
pub(crate) mod inheritance;
#[cfg(windows)]
mod journal;
#[cfg(windows)]
pub(crate) mod lock;
#[cfg(windows)]
pub(crate) mod object;
#[cfg(windows)]
mod profile;
#[cfg(windows)]
pub(crate) use profile::Profile;
#[cfg(windows)]
mod rollback;
#[cfg(windows)]
mod shared;

#[cfg(windows)]
struct Root {
    path: PathBuf,
    object: Object,
    write: bool,
}

#[cfg(windows)]
pub(crate) fn recover_abandoned() -> io::Result<()> {
    let _transaction = Lock::acquire("tree", None)?;
    let (directory, _pin) = journal::directory()?;
    recover(&directory, &[])
}

#[cfg(windows)]
fn recover(directory: &Path, requested: &[Root]) -> io::Result<()> {
    let grants = journal::recover(directory, requested);
    let profiles = profile::recover(directory);
    let swept = journal::sweep(directory);
    grants.and(profiles).and(swept)
}

#[cfg(windows)]
pub(crate) struct Grants {
    journal: journal::Journal,
    anchors: Vec<Root>,
    _journal_pin: Object,
}

#[cfg(windows)]
impl Grants {
    pub(crate) fn apply(
        policy: &Policy,
        sid: PSID,
        owner: HANDLE,
        expected: Option<&crate::runtime_paths::RuntimeAnchors>,
    ) -> io::Result<Self> {
        let mut roots = BTreeMap::<PathBuf, bool>::new();
        for (paths, write) in [(&policy.read_roots, false), (&policy.write_roots, true)] {
            for path in paths {
                roots.insert(local_path(path)?, write);
            }
        }
        let mut opened = Vec::new();
        for (path, write) in roots {
            let optional_read =
                !write && !expected.is_some_and(|expected| expected.is_acl_root(&path));
            let object = match Object::open(&path, write, true) {
                Ok(Some(object)) => object,
                // Protected locations such as Program Files cannot be edited by a standard user.
                // On read-only roots the kernel's existing rules still decide access.
                Err(error) if optional_read && error.kind() == io::ErrorKind::PermissionDenied => {
                    continue;
                }
                Ok(None) if optional_read => continue,
                Ok(None) => {
                    return Err(invalid(format!(
                        "sandbox root is a reparse point or a multiply linked file: {}",
                        path.display()
                    )));
                }
                Err(error) => return stage(&format!("open {}", path.display()), Err(error)),
            };
            if let Some(expected) = expected {
                expected.verify_acl_root(&path, object.id())?;
            }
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
        // An explicitly requested subdirectory with the same access is covered by its parent.
        // Keep roots disjoint so each writable object has exactly one integrity baseline.
        opened.retain(|root| {
            !requested.iter().any(|(path, write)| {
                *write == root.write && path != &root.path && root.path.starts_with(path)
            })
        });
        recover(&directory, &opened)?;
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
        let active = shared::active(&directory)?;
        let mut plan = rollback::Plan::capture(&opened, sid, &active, alive)?;
        shared::prepare(&directory, &mut plan)?;
        let mut grants = Self {
            journal: journal::Journal::begin(&directory, plan)?,
            anchors: opened,
            _journal_pin: journal_pin,
        };
        #[cfg(test)]
        let _fixture_lock = tests::after_capture()?;
        grants.journal.plan().grant(&directory, sid, alive)?;
        if grants.journal.plan().joining {
            // The first worker may have created descendants between capture and the parent's
            // inheritable grant. Include only identities still missing this SID after that grant.
            // Publish their rollback entries before modifying any of them.
            let mut retries = 4;
            loop {
                let mut missing =
                    grants
                        .journal
                        .plan()
                        .missing(&grants.anchors, sid, &active, alive)?;
                // Remember every visited identity even if its new ACEs were already inherited.
                shared::extend_baselines(&directory, &mut missing)?;
                if !missing.any_missing() {
                    break;
                }
                if retries == 0 {
                    return Err(io::Error::other(
                        "sandbox data kept changing during ACL setup",
                    ));
                }
                retries -= 1;
                grants.journal.extend(missing, sid, alive)?;
            }
        }
        grants.anchors.retain(|root| root.write);
        Ok(grants)
    }

    pub(crate) fn record_worker(&self, process: HANDLE) -> io::Result<()> {
        self.journal.record_worker(process)
    }

    pub(crate) fn release(&mut self) -> io::Result<()> {
        let _transaction = Lock::acquire("tree", None)?;
        self.journal.finish()?;
        self.anchors.clear();
        Ok(())
    }
}

#[cfg(windows)]
impl Drop for Grants {
    fn drop(&mut self) {
        if let Err(error) = self.release() {
            eprintln!("atd-sandbox-helper: revoking temporary NTFS access: {error}");
        }
    }
}

#[cfg(windows)]
fn overlap(left: &Path, right: &Path) -> bool {
    let within = |path: &Path, root: &Path| {
        path.ancestors()
            .any(|ancestor| crate::native::equal_path(ancestor.as_os_str(), root.as_os_str()))
    };
    within(left, right) || within(right, left)
}

#[cfg(windows)]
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

#[cfg(windows)]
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
            Err(error) if Object::missing(&error) => {}
            Err(error) => return stage(&format!("inspect {}", path.display()), Err(error)),
        }
    }
    Ok(())
}

#[cfg(all(windows, test))]
mod tests;
