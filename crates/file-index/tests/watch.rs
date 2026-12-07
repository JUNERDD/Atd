//! Live updates while the index runs.

mod common;

use std::fs;

use common::{Fixture, finds, wait_for};

#[test]
fn follows_creates_renames_and_removals() {
    let fixture = Fixture::new();
    let existing = fixture.write("work/existing.md", "old");
    let index = fixture.ready();

    let created = fixture.write("work/fresh-idea.md", "new");
    wait_for(|| finds(&index, "fresh", &created), "a created file");

    let renamed = fixture.home.join("work/renamed-idea.md");
    fs::rename(&created, &renamed).unwrap();
    wait_for(|| finds(&index, "renamed", &renamed), "a rename target");
    wait_for(
        || !finds(&index, "fresh", &created),
        "a rename source to disappear",
    );

    let nested = fixture.write("work/project/src/module.ts", "code");
    wait_for(|| finds(&index, "module", &nested), "a file in new folders");
    fs::rename(
        fixture.home.join("work/project"),
        fixture.home.join("work/moved"),
    )
    .unwrap();
    let moved = fixture.home.join("work/moved/src/module.ts");
    wait_for(
        || finds(&index, "module", &moved),
        "a file in a moved folder",
    );
    assert!(!finds(&index, "module", &nested));

    fs::remove_file(&existing).unwrap();
    wait_for(|| !finds(&index, "existing", &existing), "a removed file");
    fs::remove_dir_all(fixture.home.join("work/moved")).unwrap();
    wait_for(
        || !finds(&index, "module", &moved),
        "a removed folder's files",
    );
    assert!(index.status().error.is_none());
}

#[test]
fn live_changes_respect_the_same_exclusions_as_the_walk() {
    let fixture = Fixture::new();
    fs::create_dir_all(fixture.home.join("repo/.git")).unwrap();
    fs::write(fixture.home.join("repo/.gitignore"), "build-out/\n").unwrap();
    let index = fixture.ready();

    // Excluded by gitignore on an ancestor and by name; outside work trees, by extension and
    // as hidden.
    let ignored = fixture.write("repo/build-out/nested/deep/ignored.md", "x");
    let dependency = fixture.write("repo/node_modules/pkg/dependency.md", "x");
    let binary = fixture.write("loose/picture.png", "x");
    let hidden = fixture.write("loose/.cache/hidden.md", "x");
    // Inside a work tree the ignore rules decide, whatever the name.
    let kept = fixture.write("repo/.cache/picture.png", "x");
    // The native stream delivers in order, so the sentinel follows these writes.
    let sentinel = fixture.write("repo/sentinel.md", "x");
    wait_for(|| finds(&index, "sentinel", &sentinel), "the sentinel");
    assert!(!finds(&index, "ignored", &ignored));
    assert!(!finds(&index, "dependency", &dependency));
    assert!(!finds(&index, "picture", &binary));
    assert!(!finds(&index, "hidden", &hidden));
    assert!(finds(&index, "picture", &kept));

    // Rule changes take effect at once: a new ignore entry, a marker added later.
    fs::write(
        fixture.home.join("repo/.gitignore"),
        "build-out/\n.cache/\n",
    )
    .unwrap();
    wait_for(
        || !finds(&index, "picture", &kept),
        "a newly ignored folder to drop out",
    );
    let quiet = fixture.write("quiet/private.md", "x");
    wait_for(
        || finds(&index, "private", &quiet),
        "a file before its folder is marked",
    );
    fs::write(fixture.home.join("quiet/.metadata_never_index"), "").unwrap();
    wait_for(
        || !finds(&index, "private", &quiet),
        "a marked folder to drop out",
    );
}

#[cfg(target_os = "windows")]
#[test]
fn a_replaced_root_is_reconciled_and_watched_again() {
    let fixture = Fixture::new();
    let previous = fixture.write("work/previous.md", "old root");
    let index = fixture.ready();
    fs::rename(&fixture.home, fixture.home.with_file_name("former-home")).unwrap();
    fs::create_dir(&fixture.home).unwrap();
    let missed = fixture.write("work/created-during-reconnect.md", "new root");
    wait_for(
        || finds(&index, "created during reconnect", &missed),
        "changes during reconnect",
    );
    assert!(!finds(&index, "previous", &previous));

    let live = fixture.write("work/later.md", "new changes");
    wait_for(
        || finds(&index, "later", &live),
        "continued notifications in the new root",
    );
    assert!(index.status().error.is_none());
}

#[cfg(target_os = "windows")]
#[test]
fn a_case_only_folder_rename_replaces_the_persisted_spelling() {
    let fixture = Fixture::new();
    fixture.write("Docs/笔记.md", "text");
    let index = fixture.ready();
    fs::rename(fixture.home.join("Docs"), fixture.home.join("DOCS")).unwrap();
    let has_new_spelling = |index: &file_index::FileIndex| {
        let hits = index.query("笔记", 100).unwrap();
        hits.len() == 1 && hits[0].location == "DOCS"
    };
    wait_for(|| has_new_spelling(&index), "the new spelling");
    index.close().unwrap();
    drop(index);
    assert!(has_new_spelling(&fixture.open()));
}

#[cfg(target_os = "windows")]
#[test]
fn directory_attribute_changes_reconcile_the_subtree() {
    use std::os::windows::ffi::OsStrExt;

    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, SetFileAttributesW,
    };

    let fixture = Fixture::new();
    let note = fixture.write("Visible/work.md", "still on disk");
    let index = fixture.ready();
    let folder: Vec<u16> = fixture
        .home
        .join("Visible")
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    // SAFETY: the test directory is a live, NUL-terminated native path.
    let hidden = unsafe { SetFileAttributesW(folder.as_ptr(), FILE_ATTRIBUTE_HIDDEN) };
    assert_ne!(hidden, 0);
    wait_for(
        || !finds(&index, "work", &note),
        "hidden directory to leave the index",
    );
    assert!(note.is_file());
    // SAFETY: the same owned, NUL-terminated path is still valid.
    let visible = unsafe { SetFileAttributesW(folder.as_ptr(), FILE_ATTRIBUTE_NORMAL) };
    assert_ne!(visible, 0);
    wait_for(
        || finds(&index, "work", &note),
        "visible directory to return to the index",
    );
}

#[cfg(target_os = "windows")]
#[test]
fn large_startup_burst_converges_with_every_group_indexed() {
    const GROUPS: usize = 50;
    const FILES_PER_GROUP: usize = 100;

    let fixture = Fixture::new();
    let index = fixture.open();
    index.start().unwrap();
    for group in 0..GROUPS {
        for file in 0..FILES_PER_GROUP {
            fixture.write(&format!("group{group:02}/bulk-note-{file:03}.md"), "burst");
        }
    }
    wait_for(
        || {
            (0..GROUPS).all(|group| {
                let location = format!("group{group:02}");
                let hits = index
                    .query(&format!("{location}/bulk"), FILES_PER_GROUP)
                    .unwrap();
                hits.len() == FILES_PER_GROUP && hits.iter().all(|hit| hit.location == location)
            })
        },
        "all 5,000 files written after the watcher was armed",
    );
    assert!(index.status().error.is_none());
}
