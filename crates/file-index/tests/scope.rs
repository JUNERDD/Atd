//! The first walk: which files the index keeps, and where it says they are.

mod common;

use std::fs;

use common::{Fixture, finds};

#[test]
fn keeps_attachable_files_and_applies_every_exclusion() {
    let fixture = Fixture::new();
    let kept = [
        fixture.write("notes.md", "home level"),
        fixture.write("Documents/plan.md", "nested"),
        // `Library` on macOS is only skipped directly inside home.
        fixture.write("proj/Library/inner.md", "deeper Library"),
        fixture.write("repo/keep.ts", "tracked"),
        // Inside a work tree the ignore rules decide, whatever the name or folder.
        fixture.write("repo/.gitignore", "ignored/\nsecret.txt\n"),
        fixture.write("repo/Makefile", "no extension"),
        fixture.write("repo/.github/workflows/ci.yml", "dot folder"),
        fixture.write("repo/build/output.md", "output folder git keeps"),
        // Outside a git repository `.gitignore` does not apply, as in git and ripgrep.
        fixture.write("loose/skipme.md", "not in a repo"),
    ];
    fs::write(fixture.home.join("loose/.gitignore"), "skipme.md\n").unwrap();
    let dropped = [
        fixture.write(".hidden.md", "hidden file"),
        fixture.write("Documents/.secret/hidden-dir.md", "hidden folder"),
        fixture.write("image.png.bak", "not attachable"),
        #[cfg(target_os = "macos")]
        fixture.write("Library/system.md", "home Library"),
        #[cfg(windows)]
        fixture.write("AppData/system.md", "home AppData"),
        fixture.write("proj/Library/Containers/box.md", "Raycast glob"),
        fixture.write("proj/node_modules/pkg/readme.md", "dependency tree"),
        fixture.write("proj/dist/bundle.js.md", "build output"),
        fixture.write("Tool.app/Contents/bundle.md", "app bundle"),
        fixture.write("repo/ignored/deep/ignored.md", "gitignored folder"),
        fixture.write("repo/secret.txt", "gitignored file"),
        fixture.write("quiet/never.md", "marker folder"),
        fixture.write("proj/DerivedData/derived.md", "Xcode output"),
        fixture.write("loose/Makefile", "no extension outside a repo"),
        fixture.write(
            "repo/node_modules/lib/vendored.md",
            "dependency tree in a repo",
        ),
        fixture.write("repo/.git/notes.md", "git's own folder"),
    ];
    fs::write(fixture.home.join("quiet/.metadata_never_index"), "").unwrap();

    let index = fixture.ready();
    for path in &kept {
        let stem = path.file_stem().unwrap().to_str().unwrap();
        assert!(
            finds(&index, stem, path),
            "expected {} to be indexed",
            path.display()
        );
    }
    for path in &dropped {
        let stem = path
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .split('.')
            .next()
            .unwrap();
        let stem = if stem.is_empty() { "hidden" } else { stem };
        assert!(
            !finds(&index, stem, path),
            "expected {} to be excluded",
            path.display()
        );
    }
    assert_eq!(index.status().scanned_files, kept.len() as u64);
}

#[test]
#[cfg(target_os = "macos")]
fn reports_locations_and_keeps_icloud_drive_apart_from_home() {
    let fixture = Fixture::new();
    let local = fixture.write("Projects/2026/cloud.md", "local");
    let icloud = fixture.write(
        "Library/Mobile Documents/com~apple~CloudDocs/Work/cloud.md",
        "icloud",
    );
    let top = fixture.write("cloud.md", "home level");
    let index = fixture.ready();

    let hits = index.query("cloud", 10).unwrap();
    let location = |path: &std::path::Path| {
        hits.iter()
            .find(|hit| hit.path == path)
            .map(|hit| hit.location.clone())
    };
    assert_eq!(location(&top).as_deref(), Some(""));
    assert_eq!(location(&local).as_deref(), Some("Projects/2026"));
    assert_eq!(location(&icloud).as_deref(), Some("iCloud Drive/Work"));
    // A folder name matches too: the iCloud label is part of the location.
    assert!(finds(&index, "icloud", &icloud));
    // Ids are stable per path and distinct across the three files.
    let again = index.query("cloud", 10).unwrap();
    assert_eq!(
        hits.iter().map(|hit| &hit.id).collect::<Vec<_>>(),
        again.iter().map(|hit| &hit.id).collect::<Vec<_>>()
    );
    let mut ids: Vec<_> = hits.iter().map(|hit| hit.id.clone()).collect();
    ids.dedup();
    assert_eq!(ids.len(), 3);
}

#[test]
fn ranks_like_the_typescript_search() {
    let fixture = Fixture::new();
    fixture.write("deep/er/still/budget.md", "exact, deep");
    fixture.write("budgets-2026.md", "prefix");
    fixture.write("team budget notes.txt", "word start");
    fixture.write("budget/readme.md", "folder only");
    fixture.write("report.md", "substring of the query `port`");
    fixture.write("port-notes.md", "word prefix of the query `port`");
    let index = fixture.ready();

    let hits = index.query("budget", 10).unwrap();
    assert_eq!(
        common::names(&hits),
        [
            "budget.md",
            "budgets-2026.md",
            "team budget notes.txt",
            "readme.md"
        ]
    );
    assert_eq!(hits[0].matches, [(0, 6)]);
    assert_eq!(hits[2].matches, [(5, 11)]);
    assert!(hits[3].matches.is_empty());
    assert!(hits.windows(2).all(|pair| pair[0].score >= pair[1].score));
    assert_eq!(hits[0].size, Some("exact, deep".len() as u64));
    // Mid-word matches come from the in-memory name list (R10) and rank below word matches.
    let hits = index.query("port", 10).unwrap();
    assert_eq!(common::names(&hits), ["port-notes.md", "report.md"]);
    assert_eq!(hits[1].matches, [(2, 6)]);
    // With enough word matches to fill the limit, the list is not consulted.
    assert_eq!(
        common::names(&index.query("port", 1).unwrap()),
        ["port-notes.md"]
    );
}

#[test]
fn an_empty_query_lists_recently_modified_files() {
    let fixture = Fixture::new();
    fixture.write("Documents/fresh.md", "new");
    let index = fixture.ready();
    assert_eq!(common::names(&index.query("", 10).unwrap()), ["fresh.md"]);
    assert_eq!(common::names(&index.query("f", 10).unwrap()), ["fresh.md"]);
}

#[cfg(windows)]
mod windows {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::process::Command;

    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_SYSTEM, SetFileAttributesW,
    };

    use super::*;
    use crate::common::wait_for;

    fn attributes(path: &Path, flags: u32) {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: the path is a live NUL-terminated UTF-16 string.
        let ok = unsafe { SetFileAttributesW(wide.as_ptr(), flags) };
        assert_ne!(
            ok,
            0,
            "{}: {}",
            path.display(),
            std::io::Error::last_os_error()
        );
    }

    #[test]
    fn pasted_paths_match_and_the_walk_skips_windows_metadata_and_junctions() {
        let fixture = Fixture::new();
        fixture.write("repo/.git/config", "");
        let kept = fixture.write("Documents/Mixed Case/报告.md", "report");
        let hidden_in_tree = fixture.write("repo/quiet/inside.md", "hidden, but in git");
        attributes(hidden_in_tree.parent().unwrap(), FILE_ATTRIBUTE_HIDDEN);
        attributes(&hidden_in_tree, FILE_ATTRIBUTE_HIDDEN);
        let hidden = fixture.write("Documents/hidden.md", "hidden outside git");
        attributes(&hidden, FILE_ATTRIBUTE_HIDDEN);
        let hidden_dir = fixture.write("Invisible/inside.md", "hidden folder outside git");
        attributes(hidden_dir.parent().unwrap(), FILE_ATTRIBUTE_HIDDEN);
        let system = fixture.write("repo/system.md", "system attribute wins inside git");
        attributes(&system, FILE_ATTRIBUTE_SYSTEM);
        let desktop = fixture.write("repo/DeskTop.INI", "never offered inside git");
        let registry = fixture.write("repo/NTUser.DAT", "never offered inside git");
        let thumbs = fixture.write("repo/Thumbs.DB", "never offered inside git");
        let recycle = fixture.write("repo/$RECYCLE.BIN/trashed.md", "system folder");
        let volume = fixture.write("repo/SYSTEM VOLUME INFORMATION/volume.md", "system folder");

        let junction = fixture.home.join("Junction Loop");
        let output = Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/j"])
            .arg(&junction)
            .arg(&fixture.home)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );

        let index = fixture.ready();
        let pasted = kept.to_str().unwrap().to_ascii_uppercase();
        for query in [
            pasted.replace('/', "\\"),
            format!(r"\\?\{}", pasted.replace('/', "\\")),
            r"~\Documents\Mixed Case\报告.md".into(),
        ] {
            let hits = index.query(&query, 10).unwrap();
            let hit = hits.iter().find(|hit| hit.path == kept).unwrap();
            assert!(!hit.path.to_str().unwrap().starts_with(r"\\?\"));
            assert_eq!(hit.location, "Documents/Mixed Case");
            assert_eq!(hit.name, "报告.md");
        }
        assert!(finds(&index, "inside", &hidden_in_tree));
        for path in [
            hidden,
            hidden_dir,
            system,
            desktop,
            registry,
            thumbs,
            recycle,
            volume,
            junction.join("Documents/Mixed Case/报告.md"),
        ] {
            assert!(!finds(
                &index,
                path.file_stem().unwrap().to_str().unwrap(),
                &path
            ));
        }
        assert_eq!(index.status().scanned_files, 2);
    }

    #[test]
    fn incremental_changes_apply_the_same_windows_exclusions() {
        let fixture = Fixture::new();
        fixture.write("repo/.git/config", "");
        let file = fixture.write("Folder/becomes-hidden.md", "current");
        let renamed = fixture.write("repo/rename-me.md", "current");
        let index = fixture.ready();
        assert!(finds(&index, "becomes-hidden", &file));
        assert!(finds(&index, "rename-me", &renamed));

        attributes(file.parent().unwrap(), FILE_ATTRIBUTE_HIDDEN);
        let excluded = fixture.home.join("repo/Desktop.INI");
        fs::rename(&renamed, &excluded).unwrap();
        wait_for(
            || !finds(&index, "becomes-hidden", &file) && !finds(&index, "rename-me", &renamed),
            "hidden directory and renamed file to leave the index",
        );
        assert!(!finds(&index, "Desktop", &excluded));

        attributes(file.parent().unwrap(), FILE_ATTRIBUTE_NORMAL);
        let visible = fixture.home.join("repo/Visible Again.md");
        fs::rename(&excluded, &visible).unwrap();
        wait_for(
            || finds(&index, "becomes-hidden", &file) && finds(&index, "Visible Again", &visible),
            "both visible paths to return to the index",
        );

        let system = fixture.write("repo/system-new.md", "new system file");
        attributes(&system, FILE_ATTRIBUTE_SYSTEM);
        let barrier = fixture.write("repo/confirmed-new.md", "new ordinary file");
        wait_for(
            || finds(&index, "confirmed-new", &barrier),
            "ordinary new file to enter the index",
        );
        assert!(!finds(&index, "system-new", &system));
    }
}
