//! Turns a batch of file-system events into the least work that brings the index up to date.
//! Pure, so it is tested without FSEvents; `reconcile` carries the plan out.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use crate::exclusions::rule_file;

use crate::scope::at_or_below;
use crate::watch::{RawEvent, flags};

/// What planning needs to know of the scope, answered without reading the disk.
pub(crate) struct Filter<'a> {
    /// Nothing at or below the path, a folder when the flag says so, can ever be indexed.
    pub never_indexed: &'a dyn Fn(&Path, bool) -> bool,
    pub is_root: &'a dyn Fn(&Path) -> bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Plan {
    /// Events were lost for every root (ids wrapped, or a root moved): rebuild everything.
    pub rescan_all: bool,
    /// Folders to rebuild with everything below them, none nested inside another.
    pub subtrees: Vec<PathBuf>,
    /// Changed file paths grouped by parent folder, outside every subtree.
    pub files: BTreeMap<PathBuf, BTreeSet<PathBuf>>,
    /// The newest event id in the batch.
    pub last_id: Option<u64>,
    /// The replay of events recorded before the stream started has finished.
    pub history_done: bool,
}

pub(crate) fn plan(events: &[RawEvent], filter: &Filter<'_>) -> Plan {
    use flags::*;
    let mut plan = Plan::default();
    let mut subtrees = BTreeSet::new();
    for event in events {
        plan.last_id = plan.last_id.max(Some(event.id));
        let flags = event.flags;
        if flags & HISTORY_DONE != 0 {
            plan.history_done = true;
            continue;
        }
        if flags & (EVENT_IDS_WRAPPED | ROOT_CHANGED) != 0 {
            plan.rescan_all = true;
            continue;
        }
        if flags & (MOUNT | UNMOUNT) != 0 {
            // The walker never crosses into another volume.
            continue;
        }
        let structural = ITEM_CREATED | ITEM_REMOVED | ITEM_RENAMED;
        if let Some(folder) = rule_folder(event, structural) {
            // A root never starts a work tree and its marker prunes nothing, so a root's rule
            // files wait for the next rebuild instead of emptying the whole root now.
            if !(filter.is_root)(folder) && !(filter.never_indexed)(folder, true) {
                subtrees.insert(folder.to_path_buf());
            }
            continue;
        }
        let is_dir = flags & (ITEM_IS_DIR | MUST_SCAN_SUB_DIRS) != 0 || flags == 0;
        if (filter.never_indexed)(&event.path, is_dir) {
            // Home's Library, `.git` internals, dependency trees: most of FSEvents' traffic.
            continue;
        }
        if flags & MUST_SCAN_SUB_DIRS != 0 || flags == 0 {
            // Coalesced or dropped events: FSEvents only knows that something below changed.
            subtrees.insert(event.path.clone());
        } else if needs_typed_rescan(flags) {
            // On Windows, a directory can become hidden/system and older notification
            // records can omit its type. A targeted walk applies the exact coverage rules.
            subtrees.insert(event.path.clone());
        } else if flags & ITEM_IS_DIR != 0 {
            // A folder appearing, vanishing or moving changes every file below it; other folder
            // events (metadata, xattrs) change no file name.
            if flags & structural != 0 {
                subtrees.insert(event.path.clone());
            }
        } else if let Some(parent) = event.path.parent() {
            plan.files
                .entry(parent.to_path_buf())
                .or_default()
                .insert(event.path.clone());
        }
    }
    if plan.rescan_all {
        plan.files.clear();
        return plan;
    }
    // Process ancestors first even if the platform reports mixed-case paths to the same folder.
    #[cfg(target_os = "windows")]
    let subtrees = {
        let mut ordered: Vec<_> = subtrees.into_iter().collect();
        ordered.sort_by_key(|subtree| subtree.components().count());
        ordered
    };
    for subtree in subtrees {
        if !plan.subtrees.iter().any(|kept| at_or_below(&subtree, kept)) {
            plan.subtrees.push(subtree);
        }
    }
    plan.files.retain(|folder, _| {
        !plan
            .subtrees
            .iter()
            .any(|subtree| at_or_below(folder, subtree))
    });
    plan
}

#[cfg(target_os = "windows")]
fn needs_typed_rescan(flags: u32) -> bool {
    flags & flags::ITEM_TYPE_UNKNOWN != 0
        || flags & (flags::ITEM_MODIFIED | flags::ITEM_IS_DIR)
            == (flags::ITEM_MODIFIED | flags::ITEM_IS_DIR)
}

#[cfg(target_os = "macos")]
fn needs_typed_rescan(_flags: u32) -> bool {
    false
}

/// The folder whose rules an event changes: an ignore file or marker was written or removed,
/// or `.git` appeared or went away.
fn rule_folder(event: &RawEvent, structural: u32) -> Option<&Path> {
    let name = rule_file(event.path.file_name()?.to_str()?)?;
    let changes_rules = if name == ".git" {
        event.flags & structural != 0
    } else {
        event.flags & flags::ITEM_IS_DIR == 0
    };
    changes_rules.then(|| event.path.parent()).flatten()
}

#[cfg(test)]
mod tests {
    use super::flags::*;
    use super::*;

    const FILE: u32 = 0x0001_0000;

    /// Plans with nothing filtered.
    fn planned(events: &[RawEvent]) -> Plan {
        plan(
            events,
            &Filter {
                never_indexed: &|_, _| false,
                is_root: &|_| false,
            },
        )
    }

    fn event(path: &str, flags: u32, id: u64) -> RawEvent {
        RawEvent {
            path: PathBuf::from(path),
            flags,
            id,
        }
    }

    #[test]
    fn groups_file_events_by_folder() {
        let plan = planned(&[
            event("/h/a/one.md", ITEM_CREATED | FILE, 5),
            event("/h/a/two.md", ITEM_REMOVED | FILE, 7),
            event("/h/b/three.md", ITEM_RENAMED | FILE, 6),
        ]);
        assert_eq!(plan.last_id, Some(7));
        assert!(plan.subtrees.is_empty());
        assert_eq!(plan.files.len(), 2);
        assert_eq!(plan.files[&PathBuf::from("/h/a")].len(), 2);
    }

    #[test]
    fn folder_changes_become_subtrees_that_absorb_nested_work() {
        let plan = planned(&[
            event("/h/a/b", ITEM_RENAMED | ITEM_IS_DIR, 1),
            event("/h/a", ITEM_CREATED | ITEM_IS_DIR, 2),
            event("/h/a/b/c.md", ITEM_CREATED | FILE, 3),
            event("/h/z", 0x0000_1000 | ITEM_IS_DIR, 4),
            event("/h/y", MUST_SCAN_SUB_DIRS, 5),
            event("/h/ab/d.md", ITEM_CREATED | FILE, 6),
        ]);
        assert_eq!(
            plan.subtrees,
            [PathBuf::from("/h/a"), PathBuf::from("/h/y")]
        );
        // `/h/ab` shares a string prefix with `/h/a` but is not inside it.
        assert_eq!(
            plan.files.keys().collect::<Vec<_>>(),
            [&PathBuf::from("/h/ab")]
        );
    }

    #[test]
    fn lost_history_rescans_everything() {
        let plan = planned(&[
            event("/h/a.md", ITEM_CREATED | FILE, 1),
            event("/h", ROOT_CHANGED, 2),
        ]);
        assert!(plan.rescan_all);
        assert!(plan.files.is_empty());
        let replayed = planned(&[event("", HISTORY_DONE, 9)]);
        assert!(replayed.history_done && !replayed.rescan_all);
        assert_eq!(replayed.last_id, Some(9));
    }
}
