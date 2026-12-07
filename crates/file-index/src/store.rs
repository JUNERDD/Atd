//! The persistent file-name store. `NameStore` is the only surface the rest of the crate sees;
//! `MinidexStore` is its sole implementation and the only code that names a `minidex` type, so a
//! breaking minidex release, a vendored copy or a replacement touches this file alone. It also
//! owns the in-memory `NameList` that queries search, kept in step with every write.

use std::fmt;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

use minidex::{FilesystemEntry, Index, Kind, VolumeType};

use crate::names::NameList;

/// One indexed file: its root's key and its stored path, `/` + displayed location + `/` + name.
/// These display paths can coincide between distinct roots.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StoredFile {
    pub root: String,
    pub rel: String,
    /// Content modification time, whole seconds since the Unix epoch.
    pub modified_secs: u64,
}

#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub(crate) struct StoreError(String);

/// Persistent, concurrently readable file-name index. Writes are durable once `persist` returns.
pub(crate) trait NameStore: Send + Sync + fmt::Debug {
    /// Inserts files or replaces the entries with the same root and path.
    fn upsert(&self, files: Vec<StoredFile>) -> Result<(), StoreError>;
    #[cfg(target_os = "macos")]
    fn contains(&self, root: &str, rel: &str) -> bool;
    /// Removes one file; returns whether it was stored. A path never stored writes nothing.
    fn remove(&self, root: &str, rel: &str) -> Result<bool, StoreError>;
    /// Removes `rel` and everything below it, `""` the whole root; returns whether anything was
    /// stored there. A tree holding nothing writes nothing.
    #[cfg(target_os = "macos")]
    fn remove_tree(&self, root: &str, rel: &str) -> Result<bool, StoreError>;
    /// Runs `read` over the in-memory list of every stored file; writes wait meanwhile.
    fn read_names(&self, read: &mut dyn FnMut(&NameList));
    /// Makes every accepted write durable.
    fn persist(&self) -> Result<(), StoreError>;
    /// Moves buffered entries into the compact on-disk form, so memory drops and the next open
    /// maps them instead of replaying a log. Slower than `persist`; for the end of a walk or close.
    fn checkpoint(&self) -> Result<(), StoreError>;
    /// Rebuilds the in-memory list from the store, after a walk interleaved its allocations
    /// with the store's own.
    #[cfg(target_os = "macos")]
    fn compact_names(&self) -> Result<(), StoreError>;
}

/// minidex 0.39.0: FST segments + mmap + write-ahead log, with background flush and compaction.
///
/// Only the store's persistence is used: its word-prefix search would trim candidates by its
/// own scoring before ours (E3-6), so queries search `names` instead, every stored path held in
/// memory (about 100 bytes per file), loaded from the index at open and updated after each
/// successful write. Each root is a minidex volume. Windows also namespaces minidex paths by
/// root because its point writes and deletes are keyed by path across volumes.
pub(crate) struct MinidexStore {
    index: Index,
    names: RwLock<NameList>,
    dir: PathBuf,
}

impl fmt::Debug for MinidexStore {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("MinidexStore")
            .field("dir", &self.dir)
            .finish()
    }
}

impl MinidexStore {
    /// Opens or creates the store in `dir`, holding minidex's directory lock until dropped, and
    /// waits for any write-ahead log left by an earlier process to be replayed.
    pub fn open(dir: &Path) -> Result<Self, StoreError> {
        std::fs::create_dir_all(dir).map_err(fail)?;
        let index = Index::open(dir).map_err(fail)?;
        index.wait_for_completed_recovery();
        let names = RwLock::new(list_all(&index)?);
        Ok(Self {
            index,
            names,
            dir: dir.to_path_buf(),
        })
    }

    fn names(&self) -> RwLockReadGuard<'_, NameList> {
        self.names
            .read()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    fn names_mut(&self) -> RwLockWriteGuard<'_, NameList> {
        self.names
            .write()
            .unwrap_or_else(|poison| poison.into_inner())
    }
}

impl NameStore for MinidexStore {
    fn upsert(&self, files: Vec<StoredFile>) -> Result<(), StoreError> {
        let entries = files.iter().map(|file| FilesystemEntry {
            path: store_path(&file.root, &file.rel),
            volume: file.root.clone(),
            kind: Kind::File,
            last_modified: file.modified_secs.saturating_mul(MICROS),
            // Access times are not tracked: APFS updates them lazily, so they do not mean "used".
            last_accessed: 0,
            category: 0,
            volume_type: VolumeType::Local,
        });
        self.index.insert_batch(entries, 1024).map_err(fail)?;
        let mut names = self.names_mut();
        for file in files {
            names.insert(file);
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn contains(&self, root: &str, rel: &str) -> bool {
        self.names().contains(root, rel)
    }

    fn remove(&self, root: &str, rel: &str) -> Result<bool, StoreError> {
        // Skipping paths never stored keeps tombstones, and the writes they cost, out of the log.
        if !self.names().contains(root, rel) {
            return Ok(false);
        }
        self.index.delete(&store_path(root, rel)).map_err(fail)?;
        Ok(self.names_mut().remove(root, rel))
    }

    #[cfg(target_os = "macos")]
    fn remove_tree(&self, root: &str, rel: &str) -> Result<bool, StoreError> {
        if !self.names().holds_tree(root, rel) {
            return Ok(false);
        }
        self.index
            .delete_by_volume_name(Some(root), rel)
            .map_err(fail)?;
        Ok(self.names_mut().remove_tree(root, rel))
    }

    fn read_names(&self, read: &mut dyn FnMut(&NameList)) {
        read(&self.names());
    }

    fn persist(&self) -> Result<(), StoreError> {
        self.index.sync().map_err(fail)
    }

    fn checkpoint(&self) -> Result<(), StoreError> {
        self.index.sync().map_err(fail)?;
        self.index.flush().map_err(fail)
    }

    #[cfg(target_os = "macos")]
    fn compact_names(&self) -> Result<(), StoreError> {
        // Rebuilt after a flush freed minidex's in-memory table: names allocated during a walk
        // sit between that table's allocations and would keep its freed pages resident.
        let mut names = self.names_mut();
        *names = NameList::default();
        *names = list_all(&self.index)?;
        Ok(())
    }
}

/// Every live file in the index: paths start with the native separator, so the empty prefix matches
/// them all, prefix tombstones applied. The scan streams entries into the list instead of
/// collecting them first, and with no early stop it always visits every entry.
fn list_all(index: &Index) -> Result<NameList, StoreError> {
    let mut names = NameList::default();
    index
        .for_each_with_prefix(None, "", |entry| {
            if entry.kind == Kind::File
                && let Some(rel) = display_path(&entry.volume, &entry.path)
            {
                names.insert(StoredFile {
                    root: entry.volume,
                    rel,
                    modified_secs: entry.last_modified / MICROS,
                });
            }
            ControlFlow::Continue(())
        })
        .map_err(fail)?;
    Ok(names)
}

// minidex walks prefixes using the platform separator. Windows uses length-prefixed root
// namespaces so even equal display locations have distinct persistent keys.
#[cfg(target_os = "windows")]
fn store_prefix(root: &str) -> String {
    format!(r"\{}\{root}", root.len())
}

#[cfg(target_os = "windows")]
fn store_path(root: &str, rel: &str) -> PathBuf {
    PathBuf::from(store_prefix(root) + &rel.replace('/', "\\"))
}

#[cfg(target_os = "macos")]
fn store_path(_root: &str, rel: &str) -> PathBuf {
    PathBuf::from(rel)
}

#[cfg(target_os = "windows")]
fn display_path(root: &str, path: &Path) -> Option<String> {
    let path = path.to_str()?.strip_prefix(&store_prefix(root))?;
    path.starts_with('\\').then(|| path.replace('\\', "/"))
}

#[cfg(target_os = "macos")]
fn display_path(_root: &str, path: &Path) -> Option<String> {
    Some(path.to_string_lossy().into_owned())
}

/// minidex timestamps are microseconds, the unit its own recency filter and scoring expect.
const MICROS: u64 = 1_000_000;

fn fail(error: impl fmt::Display) -> StoreError {
    StoreError(error.to_string())
}
