//! Persistent file-name index of the known-format files under the home folder, kept current with
//! native file-system notifications. After a first walk, macOS resumes the saved FSEvents
//! history and Windows reconciles the saved index with a background walk.
//!
//! - Scope: `scope.rs`, `exclusions.rs` (the earlier search's rules merged with Raycast's; inside
//!   git work trees, every file the repository's ignore rules keep), ignore files through the
//!   `ignore` crate (`walk.rs`), local internal volumes only (`volume.rs`).
//! - Storage: `store.rs`, a `NameStore` trait whose only implementation wraps minidex, plus the
//!   in-memory `names.rs` list behind it that queries search.
//! - Updates: `watch.rs` → `plan.rs` → `reconcile.rs`, driven by `engine.rs` and
//!   `background.rs`.
//! - Queries: `pattern.rs` parses them, `search.rs` scans every name, `fuzzy.rs` scores fuzzy
//!   name matches, `rank.rs` orders the hits (the only ranker file search has), `fold.rs` folds
//!   case, accents, width and separators.

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
compile_error!("file-index supports macOS and Windows");

mod background;
mod engine;
mod exclusions;
mod extensions;
mod fold;
mod fuzzy;
mod names;
mod pattern;
mod plan;
mod query;
mod rank;
mod reconcile;
mod scope;
mod search;
mod state;
mod store;
mod volume;
mod walk;
mod watch;
#[cfg(target_os = "macos")]
mod watch_macos;
#[cfg(target_os = "windows")]
mod watch_windows;
#[cfg(target_os = "windows")]
mod watch_windows_parse;
#[cfg(target_os = "windows")]
mod watch_windows_request;

use std::path::{Path, PathBuf};

pub use engine::FileIndex;
pub use extensions::Extensions;
pub use fold::NameRange;
#[cfg(windows)]
pub use scope::windows_display_path;
pub use scope::{ICLOUD_LABEL, RootSpec};

/// What `FileIndex::open` indexes.
#[derive(Debug, Clone)]
pub struct IndexOptions {
    pub roots: Vec<RootSpec>,
    /// Extensions of the formats to index, from the caller's searchable formats (see `Extensions`).
    pub extensions: Vec<String>,
}

impl IndexOptions {
    /// Home and iCloud Drive, the scope the current file search uses.
    pub fn home(home: &Path, extensions: Vec<String>) -> Self {
        Self {
            roots: RootSpec::home(home),
            extensions,
        }
    }
}

/// One search result.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    /// Stable for a path across queries and restarts: FNV-1a 64 of the path bytes, in hex.
    pub id: String,
    /// Real, absolute path. Callers keep it out of any renderer-facing reply.
    pub path: PathBuf,
    pub name: String,
    /// Parent folder as shown to the user: home-relative, or under `iCloud Drive` ('' = home).
    pub location: String,
    /// Rank score; higher is better. Results come sorted, ties already broken.
    pub score: i64,
    /// Epoch milliseconds, read when the query ran.
    pub modified_ms: Option<u64>,
    pub size: Option<u64>,
    /// Where the query matched the name: sorted, non-overlapping UTF-16 ranges into the NFC
    /// name, covering whole characters with their marks. Empty when only the folder matched or
    /// the query was empty.
    pub matches: Vec<NameRange>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    /// Opened, `start` not called yet. Queries answer from the saved store.
    Idle,
    /// A walk is bringing the index up to date. Windows keeps the saved names available.
    Scanning,
    /// Resumed: the events recorded while the index was closed are being applied, so queries
    /// may still show files as they were then.
    Replaying,
    /// Up to date and following file-system events.
    Watching,
    /// Background work failed (`Status::error` says why): queries answer from the store, which
    /// may be missing changes until the index is opened again and refreshed.
    Failed,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Status {
    pub phase: Phase,
    /// `start` resumed from a saved event id instead of walking every root.
    pub resumed: bool,
    /// Files written by walks since `start`, full or partial.
    pub scanned_files: u64,
    /// Every event up to this id is reflected in the store. On Windows the id is zero.
    pub last_event_id: u64,
    /// Roots left out because they are not on a local, internal volume.
    pub skipped_roots: Vec<PathBuf>,
    /// The last background failure, with the phase at `Failed`. The saved state is then marked
    /// incomplete, so the next `open` walks the roots to account for missed changes.
    pub error: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid index options: {0}")]
    InvalidOptions(String),
    #[error("index store failed: {0}")]
    Store(String),
    #[error("file-system events failed: {0}")]
    Watch(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("internal error: {0}")]
    Internal(String),
    #[error("the index is closed")]
    Closed,
}

impl From<store::StoreError> for Error {
    fn from(error: store::StoreError) -> Self {
        Error::Store(error.to_string())
    }
}
