//! What the index leaves out, merged from two sources:
//!
//! - The service's earlier search scope (`scope.ts`): hidden entries, `.app` bundles, the
//!   directory names below, and the OS-owned `Library` folder directly in home. Inside a git work
//!   tree the repository's ignore rules decide instead (`scope.rs`), and only the dependency and
//!   tool folders that are never anyone's files stay out.
//! - Raycast 2.0's file indexer: the override globs below, read from the strings of
//!   `/Applications/Raycast.app/.../backend/indexer.darwin-arm64.node` (Raycast bundle dated
//!   2025-09-25 on the author's machine). Most of them sit under hidden folders or home's
//!   `Library`, which scope.ts already skips; they are kept verbatim so a nested `Library` folder
//!   (which scope.ts keeps searchable below home level) and future scope changes behave like
//!   Raycast. Raycast also honors `.metadata_never_index` marker files, as Spotlight does.
//!
//! Raycast's binary lists further bare names (`Caches`, `Application Support`, `vendor`, `tmp`,
//! ...) without context showing whether they are exclusions or classification hints, so they are
//! not adopted; ranking already demotes cache and output folders (see `rank::NOISY_FOLDERS`).

/// Directory names skipped at any depth, inside work trees too, compared in lower case.
pub(crate) const ALWAYS_EXCLUDED: &[&str] = &[
    ".git",
    "node_modules",
    "bower_components",
    "__pycache__",
    "site-packages",
    "deriveddata",
];

/// Output folder names also skipped at any depth outside work trees, where no ignore rules say
/// what is output (scope.ts `EXCLUDED_DIRECTORIES`).
pub(crate) const OUTPUT_DIRECTORIES: &[&str] = &["dist", "build", "out", "target", "coverage"];

/// The home-level folder holding OS and application data.
#[cfg(not(windows))]
pub(crate) const HOME_SYSTEM_FOLDER: &str = "library";
#[cfg(windows)]
pub(crate) const HOME_SYSTEM_FOLDER: &str = "appdata";

#[cfg(windows)]
const VOLUME_SYSTEM_FOLDERS: &[&str] = &["$recycle.bin", "system volume information"];
#[cfg(not(windows))]
const VOLUME_SYSTEM_FOLDERS: &[&str] = &[];

/// A directory containing this file is skipped with everything below it, as Spotlight does.
pub(crate) const NEVER_INDEX_MARKER: &str = ".metadata_never_index";

/// Files whose creation, change or removal changes which files their folder's subtree keeps:
/// the walker's ignore files, the marker, and `.git`, which starts or ends a work tree.
const RULE_FILES: &[&str] = &[".gitignore", ".ignore", NEVER_INDEX_MARKER, ".git"];

pub(crate) fn rule_file(name: &str) -> Option<&'static str> {
    RULE_FILES
        .iter()
        .copied()
        .find(|rule| matches_name(name, rule))
}

/// Raycast's exclusion globs, in `ignore` override syntax (`!` excludes).
pub(crate) const RAYCAST_GLOBS: &[&str] = &[
    "!**/Library/CloudStorage/**/.Encrypted",
    "!**/Library/CloudStorage/**/.Encrypted/**",
    "!**/Library/CloudStorage/**/.shortcut-targets-by-id",
    "!**/Library/CloudStorage/**/.shortcut-targets-by-id/**",
    "!**/Library/CloudStorage/**/.file-revisions-by-id",
    "!**/Library/CloudStorage/**/.file-revisions-by-id/**",
    "!**/Library/CloudStorage/**/.tmp",
    "!**/Library/CloudStorage/**/.tmp/**",
    "!**/Library/CloudStorage/**/.tmp.drive*",
    "!**/Library/CloudStorage/**/.tmp.drive*/**",
    "!**/Library/Containers/**",
    "!**/Library/Group Containers/**",
    "!**/Library/Application Scripts/**",
    "!**/DerivedData",
    "!**/DerivedData/**",
    "!**/.git/**",
    "!**/.jj",
    "!**/.jj/**",
    "!**/.hg",
    "!**/.hg/**",
    "!**/.svn/**",
    "!**/.bzr/**",
    "!**/.sl",
    "!**/.sl/**",
    "!**/.cargo/git",
    "!**/.cargo/git/**",
    "!**/.cargo/registry",
    "!**/.cargo/registry/**",
    "!**/.claude.json*",
    "!**/.claude/.*",
    "!**/.claude/.*/**",
    "!**/.claude/backups",
    "!**/.claude/backups/**",
    "!**/.claude/cache",
    "!**/.claude/cache/**",
    "!**/.claude/debug",
    "!**/.claude/debug/**",
    "!**/.claude/downloads",
    "!**/.claude/downloads/**",
    "!**/.claude/history.jsonl",
    "!**/.claude/ide",
    "!**/.claude/ide/**",
    "!**/.claude/paste-cache",
    "!**/.claude/paste-cache/**",
    "!**/.claude/plugins",
    "!**/.claude/plugins/**",
    "!**/.claude/projects",
    "!**/.claude/projects/**",
    "!**/.claude/session-env",
    "!**/.claude/session-env/**",
    "!**/.claude/sessions",
    "!**/.claude/sessions/**",
    "!**/.claude/shell-snapshots",
    "!**/.claude/shell-snapshots/**",
    "!**/.claude/tasks",
    "!**/.claude/tasks/**",
    "!**/.claude/telemetry",
    "!**/.claude/telemetry/**",
    "!**/.codex",
    "!**/.codex/**",
    "!**/.npm/**",
    "!**/.swiftpm/cache",
    "!**/.swiftpm/cache/**",
    "!**/.swiftpm/security",
    "!**/.swiftpm/security/**",
    "!*.temp",
    "!*.tmp",
    "!node_modules",
];

/// Whether a directory name is skipped. `in_tree` marks a folder inside a git work tree, where
/// hidden and output folders are kept unless ignore rules skip them; `home_level` a folder
/// directly inside the home root, where `Library` or `AppData` is skipped. App bundles
/// are packages, opaque like files, everywhere.
pub(crate) fn is_excluded_directory(name: &str, in_tree: bool, home_level: bool) -> bool {
    let lower = name.to_lowercase();
    lower.ends_with(".app")
        || ALWAYS_EXCLUDED.contains(&lower.as_str())
        || VOLUME_SYSTEM_FOLDERS.contains(&lower.as_str())
        || (!in_tree
            && (lower.starts_with('.')
                || OUTPUT_DIRECTORIES.contains(&lower.as_str())
                || (home_level && lower == HOME_SYSTEM_FOLDER)))
}

/// System metadata and the `.git` file that links a submodule or work tree to its repository.
#[cfg(not(windows))]
const EXCLUDED_FILES: &[&str] = &[".DS_Store", ".git"];
#[cfg(windows)]
const EXCLUDED_FILES: &[&str] = &[
    ".DS_Store",
    ".git",
    "ntuser.dat",
    "desktop.ini",
    "thumbs.db",
];

/// Hidden files are offered only inside work trees (`.gitignore`, `.oxlintrc.json`).
pub(crate) fn is_excluded_file(name: &str, in_tree: bool) -> bool {
    EXCLUDED_FILES.iter().any(|file| matches_name(name, file))
        || (!in_tree && name.starts_with('.'))
}

fn matches_name(name: &str, excluded: &str) -> bool {
    if cfg!(windows) {
        name.eq_ignore_ascii_case(excluded)
    } else {
        name == excluded
    }
}

#[cfg(windows)]
pub(crate) fn is_excluded_metadata(metadata: &std::fs::Metadata, in_tree: bool) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM};

    let attributes = metadata.file_attributes();
    // Rust's Windows FileType detects name-surrogate reparse points, including junctions, without
    // treating OneDrive placeholders as links.
    metadata.file_type().is_symlink()
        || attributes & FILE_ATTRIBUTE_SYSTEM != 0
        || (!in_tree && attributes & FILE_ATTRIBUTE_HIDDEN != 0)
}
