//! The saved store answers before a restart accounts for changes made while it was closed.

mod common;

use std::fs;

use common::{Fixture, finds, wait_for};
use file_index::{FileIndex, Phase};

#[test]
fn reopening_answers_from_the_saved_store_before_start() {
    let fixture = Fixture::new();
    let kept = fixture.write("Documents/ledger.md", "saved");
    let index = fixture.ready();
    let saved_id = index.status().last_event_id;
    #[cfg(target_os = "macos")]
    assert_ne!(saved_id, 0);
    #[cfg(target_os = "windows")]
    assert_eq!(saved_id, 0);
    index.close().unwrap();
    drop(index);

    let reopened = fixture.open();
    let status = reopened.status();
    assert_eq!(status.phase, Phase::Idle);
    assert_eq!(status.last_event_id, saved_id);
    assert!(
        finds(&reopened, "ledger", &kept),
        "the store should survive a restart"
    );
    assert!(
        finds(&reopened, "edge", &kept),
        "mid-word matches should survive a restart"
    );
    reopened.start().unwrap();
    assert_eq!(reopened.status().resumed, cfg!(target_os = "macos"));
    // Replaying until FSEvents has delivered what happened while the index was closed.
    wait_for(
        || reopened.status().phase == Phase::Watching,
        "the replay to end",
    );
    let status = reopened.status();
    assert_eq!(status.scanned_files, 0, "unchanged records need no writes");
}

#[test]
fn a_restart_applies_changes_made_while_closed() {
    let fixture = Fixture::new();
    let removed = fixture.write("drafts/obsolete.md", "gone soon");
    let renamed_from = fixture.write("drafts/before.md", "renamed soon");
    let index = fixture.ready();
    index.close().unwrap();
    drop(index);

    // Changes while no process watches.
    let added = fixture.write("drafts/offline-added.md", "new");
    fs::remove_file(&removed).unwrap();
    let renamed_to = fixture.home.join("drafts/after.md");
    fs::rename(&renamed_from, &renamed_to).unwrap();
    let moved_folder = fixture.write("inbox/sub/moved.md", "folder moves");
    fs::rename(fixture.home.join("inbox"), fixture.home.join("archive")).unwrap();
    let moved_to = fixture.home.join("archive/sub/moved.md");

    let index = fixture.open();
    index.start().unwrap();
    assert_eq!(index.status().resumed, cfg!(target_os = "macos"));
    wait_for(|| finds(&index, "offline", &added), "the offline file");
    wait_for(|| finds(&index, "after", &renamed_to), "the rename target");
    wait_for(
        || finds(&index, "moved", &moved_to),
        "the moved folder's file",
    );
    assert!(
        finds(&index, "ffline", &added),
        "replayed files are matched mid-word"
    );
    assert!(!finds(&index, "obsolete", &removed));
    assert!(!finds(&index, "before", &renamed_from));
    assert!(!finds(&index, "moved", &moved_folder));
    assert_eq!(
        index.status().scanned_files,
        3,
        "only added file records are written"
    );
}

#[test]
fn a_different_extension_list_or_a_damaged_state_rebuilds() {
    let fixture = Fixture::new();
    let text = fixture.write("a/plain.txt", "text");
    let index = fixture.ready();
    index.close().unwrap();
    drop(index);

    // The caller's attachment rules dropped `txt`: the store is discarded and rebuilt.
    let narrower = FileIndex::open(&fixture.data, fixture.options_with(&["md"])).unwrap();
    assert!(!finds(&narrower, "plain", &text));
    narrower.start().unwrap();
    assert!(!narrower.status().resumed);
    wait_for(|| narrower.status().phase == Phase::Watching, "the rebuild");
    narrower.close().unwrap();
    drop(narrower);

    fs::write(fixture.data.join("state.json"), b"{ damaged").unwrap();
    let index = fixture.open();
    index.start().unwrap();
    assert!(!index.status().resumed);
    wait_for(|| finds(&index, "plain", &text), "the rebuilt entry");
}

#[test]
fn an_interrupted_first_walk_still_ends_complete() {
    let fixture = Fixture::new();
    for index in 0..300 {
        fixture.write(&format!("bulk/{index:03}/file-{index}.md"), "bulk");
    }
    let index = fixture.open();
    index.start().unwrap();
    // Close at once: a walk cut short leaves the state incomplete, so the reopened index walks
    // again instead of resuming a partial store.
    index.close().unwrap();
    drop(index);

    let reopened = fixture.open();
    reopened.start().unwrap();
    wait_for(|| reopened.status().phase == Phase::Watching, "the walk");
    assert_eq!(reopened.query("file", 100).unwrap().len(), 100);
    let bulk = reopened.query("bulk", 100).unwrap();
    assert_eq!(bulk.len(), 100, "every file matches the `bulk` folder word");
}

#[cfg(target_os = "windows")]
#[test]
fn reconciliation_keeps_cached_names_and_updates_metadata_and_deletions() {
    use std::time::{Duration, UNIX_EPOCH};

    let fixture = Fixture::new();
    let unchanged = fixture.write("Documents/ledger.md", "saved");
    let removed = fixture.write("Documents/discarded.md", "removed");
    let updated = fixture.write("Documents/refreshed.md", "modified");
    let file = fs::OpenOptions::new().write(true).open(&updated).unwrap();
    file.set_modified(UNIX_EPOCH + Duration::from_secs(1_500_000_000))
        .unwrap();
    drop(file);
    let index = fixture.ready();
    assert!(!finds(&index, "", &updated));
    index.close().unwrap();
    drop(index);

    fs::remove_file(&removed).unwrap();
    fs::write(&updated, "changed while the index was closed").unwrap();
    let added = fixture.write("Documents/new entry.md", "new");
    let reopened = fixture.open();
    assert!(finds(&reopened, "ledger", &unchanged));
    assert!(!finds(&reopened, "new entry", &added));
    assert!(!finds(&reopened, "", &updated));
    reopened.start().unwrap();
    wait_for(
        || reopened.status().phase == Phase::Watching,
        "the reconciliation",
    );
    assert!(finds(&reopened, "new entry", &added));
    assert!(finds(&reopened, "", &updated));
    assert_eq!(reopened.status().scanned_files, 2);
    reopened.close().unwrap();
    drop(reopened);

    // Recreating the old path would make it searchable before start if its saved name survived.
    fs::write(&removed, "created after reconciliation").unwrap();
    let reopened = fixture.open();
    assert!(!finds(&reopened, "discarded", &removed));
    assert!(finds(&reopened, "ledger", &unchanged));
}

#[cfg(target_os = "windows")]
#[test]
fn matching_display_paths_in_two_roots_survive_reopen_and_independent_deletion() {
    use file_index::RootSpec;

    let fixture = Fixture::new();
    let home_file = fixture.write("OneDrive/shared-note.md", "under home");
    let external = fixture.home.with_file_name("external-cloud");
    fs::create_dir(&external).unwrap();
    let external_file = external.join("shared-note.md");
    fs::write(&external_file, "in separate root").unwrap();
    let mut options = fixture.options();
    options.roots = vec![
        RootSpec {
            path: fixture.home.clone(),
            label: String::new(),
            skips_system_folder: true,
        },
        RootSpec {
            path: external,
            label: "OneDrive".into(),
            skips_system_folder: false,
        },
    ];
    let open = || FileIndex::open(&fixture.data, options.clone()).unwrap();

    let index = open();
    index.start().unwrap();
    wait_for(
        || index.status().phase == Phase::Watching,
        "both roots to scan",
    );
    index.close().unwrap();
    drop(index);

    let index = open();
    assert!(finds(&index, "shared note", &home_file));
    assert!(finds(&index, "shared note", &external_file));
    index.start().unwrap();
    wait_for(
        || index.status().phase == Phase::Watching,
        "both roots to reconcile",
    );
    fs::remove_file(&home_file).unwrap();
    let sentinel = fixture.write("OneDrive/sentinel.md", "after removing the home file");
    wait_for(
        || finds(&index, "sentinel", &sentinel),
        "the home root's later notification",
    );
    index.close().unwrap();
    drop(index);

    fs::write(&home_file, "restored while closed").unwrap();
    let index = open();
    assert!(!finds(&index, "shared note", &home_file));
    assert!(finds(&index, "shared note", &external_file));
}
