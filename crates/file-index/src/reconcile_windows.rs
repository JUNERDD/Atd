//! Windows snapshot-and-diff reconciliation backend for `reconcile`.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use super::Applied;
use crate::Error;
use crate::scope::{Scope, at_or_below, same_path};
use crate::store::NameStore;
use crate::walk::{self, Focus};

/// Reconciles a path that may hold a changed folder, a file, or neither by the time it is read.
pub(crate) fn rebuild(
    scope: &Arc<Scope>,
    store: &dyn NameStore,
    root: usize,
    folder: &Path,
    stop: &AtomicBool,
) -> Result<Applied, Error> {
    let focus = if same_path(folder, &scope.roots[root].path) {
        Focus::All
    } else {
        Focus::Subtree(folder)
    };
    write_diff(scope, store, root, focus, stop)
}

pub(super) fn refresh_files(
    scope: &Arc<Scope>,
    store: &dyn NameStore,
    folder: &Path,
    _files: &BTreeSet<PathBuf>,
    stop: &AtomicBool,
) -> Result<Applied, Error> {
    let Some((root, _)) = scope.root_of(folder) else {
        return Ok(Applied::default());
    };
    // Notification paths can use different casing, and a rename may change only case.
    // Reconcile the immediate children against the spellings the directory actually holds.
    write_diff(scope, store, root, Focus::Children(folder), stop)
}

fn write_diff(
    scope: &Arc<Scope>,
    store: &dyn NameStore,
    root: usize,
    focus: Focus<'_>,
    stop: &AtomicBool,
) -> Result<Applied, Error> {
    let key = scope.roots[root].key();
    let remaining = Mutex::new(snapshot(scope, store, root, &key, focus));
    let result = Mutex::new(Ok::<_, Error>(Applied::default()));
    let root_path = &scope.roots[root].path;
    if available_root(root_path, matches!(focus, Focus::All)) {
        walk::walk(scope, root, focus, stop, &|mut files| {
            {
                let mut remaining = remaining.lock().unwrap_or_else(PoisonError::into_inner);
                files.retain(|file| remaining.remove(&file.rel) != Some(file.modified_secs));
            }
            if !files.is_empty() {
                let mut result = result.lock().unwrap_or_else(PoisonError::into_inner);
                if let Ok(applied) = &mut *result {
                    let count = files.len() as u64;
                    match store.upsert(files) {
                        Ok(()) => applied.add(Applied {
                            written: count,
                            changed: true,
                        }),
                        Err(error) => *result = Err(error.into()),
                    }
                }
            }
        });
    }
    let mut applied = result
        .into_inner()
        .unwrap_or_else(PoisonError::into_inner)?;
    for rel in remaining
        .into_inner()
        .unwrap_or_else(PoisonError::into_inner)
        .keys()
    {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        applied.changed |= store.remove(&key, rel)?;
    }
    Ok(applied)
}

fn available_root(path: &Path, check_volume: bool) -> bool {
    // Windows' symlink_metadata distinguishes name-surrogate reparse points from actual
    // directories, including directories managed by the Cloud Files filter.
    std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir())
        && (!check_volume || crate::volume::classify(path) == crate::volume::VolumeKind::Local)
}

fn snapshot(
    scope: &Scope,
    store: &dyn NameStore,
    root: usize,
    key: &str,
    focus: Focus<'_>,
) -> HashMap<String, u64> {
    let mut snapshot = HashMap::new();
    store.read_names(&mut |names| {
        if let Focus::Children(path) = focus
            && let Some(folder) = scope.relative(root, path)
            && let Some(entries) = names.folder(key, &folder)
        {
            snapshot.extend(
                entries
                    .files()
                    .map(|(name, stored)| (format!("{folder}/{name}"), stored.modified_secs)),
            );
            return;
        }
        for (stored_root, folder, entries) in names.folders() {
            if stored_root != key {
                continue;
            }
            let keep = match focus {
                Focus::All => true,
                Focus::Children(path) => same_path(&scope.absolute(root, folder), path),
                Focus::Subtree(path) => at_or_below(&scope.absolute(root, folder), path),
            };
            let same_folder = match focus {
                Focus::Subtree(path) if !keep => path
                    .parent()
                    .is_some_and(|parent| same_path(&scope.absolute(root, folder), parent)),
                _ => false,
            };
            if keep || same_folder {
                for (name, stored) in entries.files() {
                    let rel = format!("{folder}/{name}");
                    if keep
                        || matches!(focus, Focus::Subtree(path) if same_path(&scope.absolute(root, &rel), path))
                    {
                        snapshot.insert(rel, stored.modified_secs);
                    }
                }
            }
        }
    });
    snapshot
}
