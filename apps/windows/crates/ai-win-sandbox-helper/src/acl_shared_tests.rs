use super::*;

pub(super) const SECOND: &str = "S-1-15-2-7001-7002-7003-7004-7005-7006-7007";

pub(super) const THIRD: &str = "S-1-15-2-8001-8002-8003-8004-8005-8006-8007";

pub(super) fn hold(root: &Path, role: &str) {
    fs::write(root.join(format!("{role}-ready")), b"1").unwrap();
    let stop = root.join(format!("{role}-stop"));
    let deadline = Instant::now() + Duration::from_secs(90);
    while !stop.exists() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
}

fn start(root: &Path, role: &str) -> Stop {
    let mut process = Stop(fixture_process(role, root));
    let ready = root.join(format!("{role}-ready"));
    let deadline = Instant::now() + Duration::from_secs(25);
    while !ready.exists() {
        assert!(
            process.0.try_wait().unwrap().is_none(),
            "{role} exited during setup"
        );
        assert!(Instant::now() < deadline, "{role} timed out during setup");
        thread::sleep(Duration::from_millis(10));
    }
    process
}

fn security(file: &Path) -> (Label, String) {
    let object = Object::open(file, true, false).unwrap().unwrap();
    (object.label().unwrap(), object.dacl_sddl().unwrap())
}

fn check_sids(file: &Path, first: bool, second: bool) {
    let object = Object::open(file, true, false).unwrap().unwrap();
    for (id, expected) in [(SID, first), (SECOND, second)] {
        let sid = parse_sid(id).unwrap();
        assert_eq!(
            object.has_grant(sid.0).unwrap(),
            expected,
            "{} {id}",
            file.display()
        );
    }
    if first || second {
        assert!(
            object
                .label()
                .unwrap()
                .low_source(object.directory())
                .is_some()
        );
    }
}

fn shared(first_dies: bool) {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let old = data.join("existing");
    fs::write(&old, b"original").unwrap();
    let dir_security = security(&data);
    let file_security = security(&old);
    let low = root.join("private-low");
    fs::create_dir(&low).unwrap();
    let low_dir = Object::open_for_update(&low, true, false).unwrap().unwrap();
    let original_low_dir = low_dir.label().unwrap();
    low_dir.set_low().unwrap();
    let incoming = low.join("incoming");
    fs::write(&incoming, b"already Low outside the data directory").unwrap();
    let incoming_security = security(&incoming);
    assert!(incoming_security.0.low_source(false).is_some());
    let mut first = start(&root, "first");
    let imported = data.join("imported");
    fs::rename(&incoming, &imported).unwrap();
    assert_eq!(security(&imported), incoming_security);
    check_sids(&imported, false, false);
    let moved = root.join("moved");
    let blocked = fs::rename(&data, &moved).unwrap_err();
    assert_eq!(
        blocked.raw_os_error(),
        Some(windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION as i32)
    );
    let before = data.join("before");
    fs::write(&before, b"created by first").unwrap();
    let mut second = start(&root, "second");
    let exported = root.join("exported");
    fs::rename(&before, &exported).unwrap();
    let during = data.join("during");
    fs::write(&during, b"created with both ACEs").unwrap();
    let records = root.join("atd-sandbox-recovery-v1");
    let baseline = fs::read_dir(&records)
        .unwrap()
        .map(|item| item.unwrap().path())
        .find(|path| path.extension().is_some_and(|ext| ext == "baseline"))
        .unwrap();
    let baseline_bytes = fs::read(&baseline).unwrap();
    for file in [&data, &old, &exported, &during] {
        check_sids(file, true, true);
    }
    let last = if first_dies {
        first.0.kill().unwrap();
        first.0.wait().unwrap();
        assert!(fixture_process("recover", &root).wait().unwrap().success());
        &mut second
    } else {
        fs::write(root.join("second-stop"), b"1").unwrap();
        assert!(second.0.wait().unwrap().success());
        &mut first
    };
    for file in [&data, &old, &exported, &during] {
        check_sids(file, !first_dies, first_dies);
    }
    let after = data.join("after");
    fs::write(&after, b"created by survivor").unwrap();
    check_sids(&after, !first_dies, first_dies);
    last.0.kill().unwrap();
    last.0.wait().unwrap();
    // After all guardians exit, simulate a temporary unreadable baseline. No cleanup receipt
    // may be committed; restoring the same private record must allow a clean retry.
    fs::write(&baseline, b"").unwrap();
    assert!(!fixture_process("recover", &root).wait().unwrap().success());
    check_sids(&old, !first_dies, first_dies);
    fs::write(&baseline, baseline_bytes).unwrap();
    for _ in 0..2 {
        assert!(fixture_process("recover", &root).wait().unwrap().success());
    }
    assert_eq!(security(&data), dir_security);
    assert_eq!(security(&old), file_security);
    assert_eq!(security(&imported), incoming_security);
    low_dir.restore_label(&original_low_dir).unwrap();
    drop(low_dir);
    for file in [&exported, &during, &after] {
        check_sids(file, false, false);
        assert_eq!(security(file).0, dir_security.0.inherited(false));
        assert_eq!(security(file).1, file_security.1);
    }
    assert!(fs::read_dir(records).unwrap().next().is_none());
    fs::rename(&data, &moved).unwrap();
    fs::rename(&moved, &data).unwrap();
}

#[test]
fn first_guardian_death_preserves_shared_lease_until_last_recovery() {
    shared(true);
}

#[test]
fn second_lease_exits_first_and_remaining_guardian_can_be_recovered() {
    shared(false);
}

#[test]
fn shared_snapshot_reconciles_atomic_replacements_and_refuses_exclusive_lock() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let live = data.join("live");
    fs::write(&live, b"old").unwrap();
    fs::write(data.join("gone"), b"removed").unwrap();
    let original = security(&live);
    let mut first = start(&root, "first");
    // A real sharing violation after journal publication must fail admission and roll back.
    assert!(fixture_process("locked", &root).wait().unwrap().success());
    check_sids(&live, true, false);
    // The ordinary open used by SQLite permits readers/writers but does not share DELETE.
    let db = data.join("db");
    fs::write(&db, b"open").unwrap();
    let held = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(&db)
        .unwrap();
    let mut second = start(&root, "replace");
    assert!(!data.join("gone").exists());
    assert_eq!(fs::read(&live).unwrap(), b"new");
    check_sids(&live, true, true);
    check_sids(&db, true, true);
    check_sids(&root.join("previous"), true, false);
    fs::write(root.join("first-stop"), b"1").unwrap();
    assert!(first.0.wait().unwrap().success());
    check_sids(&db, false, true);
    fs::write(root.join("replace-stop"), b"1").unwrap();
    assert!(second.0.wait().unwrap().success());
    drop(held);
    assert_eq!(security(&live), original);
    check_sids(&root.join("previous"), false, false);
}

#[path = "acl_retry_tests.rs"]
mod retry;

#[path = "acl_edit_tests.rs"]
mod edits;
