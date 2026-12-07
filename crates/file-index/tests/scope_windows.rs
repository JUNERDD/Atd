//! How real Windows paths move from the filesystem to search hits.

#![cfg(windows)]

mod common;

use std::fs;
use std::os::windows::ffi::OsStrExt;

use common::{Fixture, finds, wait_for};

#[test]
fn a_long_search_root_remains_watchable_and_returns_ordinary_paths() {
    let mut fixture = Fixture::new();
    let folder = "documents".repeat(16);
    fixture.home = fixture.home.join(&folder).join(&folder);
    assert!(fixture.home.as_os_str().encode_wide().count() > 260);
    let initial = fixture.write("Reports/initial-long-root.md", "initial");
    let index = fixture.ready();

    let hits = index.query(initial.to_str().unwrap(), 10).unwrap();
    assert_eq!(hits.len(), 1);
    let first = &hits[0];
    assert_eq!(first.path, initial);
    assert!(!first.path.to_str().unwrap().starts_with(r"\\?\"));
    assert_eq!(fs::read_to_string(&first.path).unwrap(), "initial");

    let new_file = fixture.write("Reports/added-long-root.md", "added");
    wait_for(
        || finds(&index, "added-long-root", &new_file),
        "a file added beneath the long root to enter the index",
    );
}

#[test]
fn an_unrepresentable_file_cannot_return_the_path_of_its_neighbor() {
    let fixture = Fixture::new();
    fixture.write("repo/.git/config", "");
    let ordinary = fixture.write("repo/quarterly.md", "ordinary file");
    let repo = ordinary.parent().unwrap().canonicalize().unwrap();
    let verbatim_only = repo.join("quarterly.md.");
    fs::write(&verbatim_only, "different file").unwrap();
    assert_eq!(
        fs::read_to_string(&verbatim_only).unwrap(),
        "different file"
    );
    assert_eq!(fs::read_to_string(&ordinary).unwrap(), "ordinary file");

    let index = fixture.ready();
    let hits = index.query("quarterly", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].path, ordinary);
    assert_eq!(hits[0].size, Some("ordinary file".len() as u64));
}
