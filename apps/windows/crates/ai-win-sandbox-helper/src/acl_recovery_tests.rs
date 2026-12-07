use super::{Grants, recover_abandoned};
use crate::{
    acl_object::{Label, Object, parse_sid},
    policy::Policy,
};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::System::Threading::GetCurrentProcess;

const ROLE: &str = "ATD_ACL_FIXTURE_ROLE";
const FIXTURE: &str = "ATD_ACL_FIXTURE_DIRECTORY";
// A synthetic package SID, used only on files created by this test.
const SID: &str = "S-1-15-2-6001-6002-6003-6004-6005-6006-6007";

fn info(file: &Path) -> (Label, bool) {
    let sid = parse_sid(SID).unwrap();
    let object = Object::open_path(file, true, false, true).unwrap().unwrap();
    (object.label().unwrap(), object.has_grant(sid.0).unwrap())
}

pub(super) fn fixture_process(role: &str, root: &Path) -> Child {
    Command::new(env::current_exe().unwrap())
        .args(["--exact", "acl::tests::fixture_entry", "--nocapture"])
        .env(ROLE, role)
        .env(FIXTURE, root)
        .env("LOCALAPPDATA", root)
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap()
}

struct Stop(Child);
impl Drop for Stop {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn fixture_entry() {
    let Ok(role) = env::var(ROLE) else { return };
    if role == "recover" {
        return recover_abandoned().unwrap();
    }
    let root = PathBuf::from(env::var_os(FIXTURE).unwrap());
    if role == "profile" {
        let _profile = crate::appcontainer::Container::new().unwrap();
        fs::write(root.join("ready"), b"1").unwrap();
        thread::sleep(Duration::from_secs(45));
        return;
    }
    let data = fs::canonicalize(root.join("data")).unwrap();
    let policy: Policy = serde_json::from_value(serde_json::json!({
        "cwd":data,"mode":"appcontainer","readRoots":[],"writeRoots":[data],"network":"denied",
        "maxProcesses":1,"lowPriority":false,"env":{},"argv":[]
    }))
    .unwrap();
    let fixture_sid = if matches!(role.as_str(), "edited" | "edit-after-capture") {
        shared::THIRD
    } else if matches!(
        role.as_str(),
        "second" | "replace" | "locked" | "locked-import"
    ) {
        shared::SECOND
    } else {
        SID
    };
    let sid = parse_sid(fixture_sid).unwrap();
    // SAFETY: GetCurrentProcess is a valid waitable process pseudohandle.
    let grants = Grants::apply(&policy, sid.0, unsafe { GetCurrentProcess() }, None);
    if matches!(role.as_str(), "edited" | "edit-after-capture") {
        let error = grants
            .err()
            .expect("an independent MIC edit must refuse a new shared lease");
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
        assert!(
            error
                .to_string()
                .contains("active sandbox integrity label changed"),
            "{error}"
        );
        return;
    }
    if matches!(role.as_str(), "locked" | "locked-import") {
        let error = grants
            .err()
            .expect("exclusive file lock must refuse ACL setup");
        assert_eq!(
            error.raw_os_error(),
            Some(windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION as i32)
        );
        return recover_abandoned().unwrap();
    }
    let _grants = grants.unwrap();
    if matches!(role.as_str(), "first" | "second" | "replace") {
        return shared::hold(&root, &role);
    }
    fs::create_dir(data.join("new")).unwrap();
    fs::write(data.join("new").join("added"), b"new data").unwrap();
    fs::hard_link(data.join("new").join("added"), root.join("added-link")).unwrap();
    // Directory junctions work for an ordinary Windows user without Developer Mode.
    let node = env::var_os("ATD_SMOKE_NODE_EXE").unwrap_or_else(|| "node.exe".into());
    let created = Command::new(node)
        .args([
            "-e",
            "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
        ])
        .arg(root.join("external-directory"))
        .arg(data.join("new-junction"))
        .status()
        .unwrap();
    assert!(created.success());
    fs::write(data.join("custom-dacl"), b"new").unwrap();
    let custom = Object::open(&data.join("custom-dacl"), true, true)
        .unwrap()
        .unwrap();
    custom.revoke(sid.0).unwrap();
    fs::write(root.join("ready"), b"1").unwrap();
    thread::sleep(Duration::from_secs(45));
}

#[test]
fn killed_guardian_restores_old_and_inherited_labels_and_preserves_renamed_data() {
    let dir = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(dir.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let old = data.join("existing.db");
    fs::write(&old, b"existing data").unwrap();
    let target = root.join("external-directory");
    fs::create_dir(&target).unwrap();
    let target_before = info(&target);
    let external = root.join("external");
    fs::write(&external, b"outside").unwrap();
    fs::hard_link(&external, data.join("preexisting-link")).unwrap();
    let external_label = info(&external).0;
    let dir_label = info(&data).0;
    let file_label = info(&old).0;
    let mut guardian = Stop(fixture_process("grant", &root));
    let deadline = Instant::now() + Duration::from_secs(25);
    while !root.join("ready").exists() {
        assert!(
            guardian.0.try_wait().unwrap().is_none(),
            "guardian setup failed"
        );
        assert!(Instant::now() < deadline, "guardian setup timed out");
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(info(&target), target_before);
    assert!(info(&data.join("new-junction")).1);
    assert_eq!(info(&external), (external_label.clone(), false));
    assert!(info(&old).1);
    assert!(info(&data.join("new").join("added")).1);
    assert!(fixture_process("recover", &root).wait().unwrap().success());
    assert!(info(&old).1, "recovery touched a live lease");
    guardian.0.kill().unwrap();
    guardian.0.wait().unwrap();
    // Change the path after the handles closed. Recovery must find the original ID and leave
    // the new occupant's security metadata alone.
    let moved = root.join("moved.db");
    fs::rename(&old, &moved).unwrap();
    let incoming = root.join("replacement");
    fs::write(&incoming, b"replacement").unwrap();
    fs::rename(&incoming, &old).unwrap();
    let replacement_label = if info(&old).1 {
        dir_label.inherited(false)
    } else {
        info(&old).0
    };
    for _ in 0..2 {
        assert!(fixture_process("recover", &root).wait().unwrap().success());
    }
    assert_eq!(info(&data), (dir_label.clone(), false));
    assert_eq!(info(&moved), (file_label, false));
    assert_eq!(info(&old), (replacement_label, false));
    let child_label = dir_label.inherited(true);
    assert_eq!(info(&data.join("new")), (child_label.clone(), false));
    assert_eq!(
        info(&data.join("new").join("added")),
        (child_label.inherited(false), false)
    );
    assert_eq!(
        info(&root.join("added-link")),
        (child_label.inherited(false), false)
    );
    assert_eq!(
        info(&data.join("custom-dacl")),
        (dir_label.inherited(false), false)
    );
    assert_eq!(info(&target), target_before);
    assert_eq!(
        info(&data.join("new-junction")),
        (dir_label.inherited(true), false)
    );
    assert_eq!(info(&external), (external_label, false));
    assert_eq!(fs::read(moved).unwrap(), b"existing data");
    assert_eq!(fs::read(old).unwrap(), b"replacement");
}

#[test]
fn single_directory_update_preserves_existing_child_security() {
    let temp = tempfile::tempdir().unwrap();
    let dir = fs::canonicalize(temp.path()).unwrap();
    let child = dir.join("existing");
    fs::write(&child, b"existing").unwrap();
    let old = info(&child);
    let parent = Object::open_for_update(&dir, true, false).unwrap().unwrap();
    let original = parent.label().unwrap();
    let sid = parse_sid(SID).unwrap();
    parent.grant(sid.0, true).unwrap();
    parent.set_low().unwrap();
    // The inheritable grant and label belong only to the opened directory. Existing children
    // can include other NTFS identities that the explicit tree walk must never modify.
    assert_eq!(info(&child), old);
    parent.restore_label(&original).unwrap();
    assert!(parent.revoke(sid.0).unwrap());
    assert_eq!(info(&child), old);
}

#[path = "acl_shared_tests.rs"]
mod shared;

pub(super) fn after_capture() -> std::io::Result<Option<fs::File>> {
    use std::os::windows::fs::OpenOptionsExt;
    let Ok(role) = env::var(ROLE) else {
        return Ok(None);
    };
    if role == "edit-after-capture" {
        let root = PathBuf::from(env::var_os(FIXTURE).expect("isolated ACL fixture directory"));
        let object = Object::open_for_update(&root.join("data/ordinary"), true, false)?.unwrap();
        let medium =
            serde_json::from_value(serde_json::json!([{"sid":"S-1-16-8192","flags":0,"mask":1}]))?;
        object.restore_label(&medium)?;
        return Ok(None);
    }
    if !matches!(role.as_str(), "replace" | "locked" | "locked-import") {
        return Ok(None);
    }
    let root = PathBuf::from(env::var_os(FIXTURE).expect("isolated ACL fixture directory"));
    let data = root.join("data");
    if matches!(role.as_str(), "locked" | "locked-import") {
        return fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(data.join(if role == "locked-import" {
                "imported"
            } else {
                "live"
            }))
            .map(Some);
    }
    fs::remove_file(data.join("gone"))?;
    fs::rename(data.join("live"), root.join("previous"))?;
    fs::write(data.join("replacement.tmp"), b"new")?;
    fs::rename(data.join("replacement.tmp"), data.join("live"))?;
    Ok(None)
}
