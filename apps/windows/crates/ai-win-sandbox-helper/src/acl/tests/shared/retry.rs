use super::*;
use crate::acl::object::Marker;
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};

fn opened(path: &Path) -> Object {
    Object::open_for_update(path, true, true).unwrap().unwrap()
}

fn baseline(root: &Path) -> PathBuf {
    fs::read_dir(root.join("atd-sandbox-recovery-v1"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|file| {
            file.extension()
                .is_some_and(|extension| extension == "baseline")
        })
        .expect("writable root baseline")
}

fn run_medium_recovery(legacy: bool) {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let empty = Label::default();
    opened(&data).restore_label(&empty).unwrap();
    fs::write(data.join("gone"), b"").unwrap();
    fs::write(data.join("live"), b"original").unwrap();
    opened(&data.join("live")).restore_label(&empty).unwrap();
    let mut first = start(&root, "first");
    let mut second = start(&root, "replace");
    // The joiner observed "live" before replacement; it never granted its SID to the old ID.
    let renamed = root.join("previous");
    check_sids(&renamed, true, false);
    fs::write(root.join("first-stop"), b"1").unwrap();
    assert!(first.0.wait().unwrap().success());
    let unknown = data.join("new-after-last-capture");
    fs::write(&unknown, b"unrecorded").unwrap();
    let sid = parse_sid(SECOND).unwrap();
    assert!(opened(&unknown).revoke(sid.0).unwrap());
    let empty_written = data.join("already-restored");
    fs::write(&empty_written, b"").unwrap();
    second.0.kill().unwrap();
    second.0.wait().unwrap();

    let record = baseline(&root);
    let marker = Marker::new(record.file_stem().unwrap().to_str().unwrap()).unwrap();
    let medium: Label = serde_json::from_value(serde_json::json!([
        {"flags":0,"mask":1,"sid":"S-1-16-8192"}
    ]))
    .unwrap();
    for path in [&renamed, &unknown] {
        check_sids(path, false, false);
        let object = opened(path);
        assert!(marker.present(&object).unwrap());
        // The old implementation could die after this one write. A new-format journal never
        // issued it, so the same exact value then belongs to an independent metadata edit.
        object.restore_label(&medium).unwrap();
    }
    // Simulate termination after the atomic final label write but before ACE cleanup.
    opened(&empty_written).restore_label(&empty).unwrap();
    assert!(marker.present(&opened(&empty_written)).unwrap());
    if legacy {
        let mut value: serde_json::Value =
            serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
        assert_eq!(
            value.as_object_mut().unwrap().remove("direct_labels"),
            Some(true.into())
        );
        fs::write(&record, serde_json::to_vec(&value).unwrap()).unwrap();
    }
    for _ in 0..2 {
        assert!(fixture_process("recover", &root).wait().unwrap().success());
    }
    for path in [&renamed, &unknown] {
        let object = opened(path);
        assert_eq!(
            object.label().unwrap(),
            if legacy {
                empty.clone()
            } else {
                medium.clone()
            }
        );
        assert!(!marker.present(&object).unwrap());
    }
    assert_eq!(opened(&empty_written).label().unwrap(), empty);
    assert!(!marker.present(&opened(&empty_written)).unwrap());
    assert!(!record.exists());
}

#[test]
fn legacy_empty_mic_retry_finishes_for_both_observed_and_unobserved_marker_only_objects() {
    run_medium_recovery(true);
}

#[test]
fn direct_mic_recovery_preserves_an_independent_explicit_medium_label() {
    run_medium_recovery(false);
}

fn disposition(file: &fs::File, delete: bool) {
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_DISPOSITION_INFO, FileDispositionInfo, SetFileInformationByHandle,
    };
    let info = FILE_DISPOSITION_INFO { DeleteFile: delete };
    // SAFETY: this temporary fixture handle has DELETE access; info is a complete input record.
    crate::native::check(unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            std::ptr::from_ref(&info).cast(),
            size_of_val(&info) as u32,
        )
    })
    .unwrap();
}

#[test]
fn reversible_pending_delete_keeps_the_identity_and_revocation_record_for_retry() {
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let file = data.join("ordinary");
    fs::write(&file, b"keep").unwrap();
    let original = security(&file);
    let mut first = start(&root, "first");
    first.0.kill().unwrap();
    first.0.wait().unwrap();
    let record = baseline(&root);
    let pending = fs::OpenOptions::new()
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .open(&file)
        .unwrap();
    disposition(&pending, true);
    // The object still exists. NTFS can report access denied on open-by-ID even when another
    // API reports delete-pending; neither result proves that the granted identity is gone.
    assert!(!fixture_process("recover", &root).wait().unwrap().success());
    assert!(record.exists());
    // The parent already restored successfully. A retry forced by a different file must
    // preserve this subsequent, independent Low label on the same recorded directory ID.
    let parent = opened(&data);
    parent.set_low().unwrap();
    let independent = parent.label().unwrap();
    drop(parent);
    disposition(&pending, false);
    drop(pending);
    let marker = Marker::new(record.file_stem().unwrap().to_str().unwrap()).unwrap();
    let object = opened(&file);
    assert!(marker.present(&object).unwrap());
    assert!(object.has_grant(parse_sid(SID).unwrap().0).unwrap());
    drop(object);
    assert!(fixture_process("recover", &root).wait().unwrap().success());
    assert_eq!(security(&file), original);
    assert_eq!(fs::read(&file).unwrap(), b"keep");
    assert_eq!(opened(&data).label().unwrap(), independent);
    assert!(!record.exists());
}

#[test]
fn absent_names_and_pending_or_denied_ntfs_lookups_are_distinct() {
    use windows_sys::Win32::Foundation::{
        ERROR_ACCESS_DENIED, ERROR_DELETE_PENDING, ERROR_FILE_NOT_FOUND, ERROR_NOT_FOUND,
        ERROR_PATH_NOT_FOUND, ERROR_SHARING_VIOLATION,
    };
    for (code, missing) in [
        (ERROR_FILE_NOT_FOUND, true),
        (ERROR_PATH_NOT_FOUND, true),
        (ERROR_NOT_FOUND, true),
        (ERROR_DELETE_PENDING, false),
        (ERROR_ACCESS_DENIED, false),
        (ERROR_SHARING_VIOLATION, false),
    ] {
        assert_eq!(
            Object::missing(&std::io::Error::from_raw_os_error(code as i32)),
            missing
        );
    }
}

#[test]
fn legacy_unrecorded_files_require_a_remaining_member_ace_for_recovery() {
    use crate::acl::rollback::{Plan, restore};
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let anchor = opened(&data);
    let empty = Label::default();
    anchor.restore_label(&empty).unwrap();
    let old_format: Plan = serde_json::from_value(serde_json::json!({
        "sid":SID, "captured":0, "roots":[{"path":data,"id":anchor.id(),"write":true}],
        "entries":[{"path":data,"id":anchor.id(),"label":anchor.label().unwrap()}]
    }))
    .unwrap();
    let sid = parse_sid(SID).unwrap();
    anchor.grant(sid.0, true).unwrap();
    anchor.set_low().unwrap();
    let inherited = data.join("created-under-legacy-lease");
    fs::write(&inherited, b"ordinary lease file").unwrap();
    assert_eq!(
        info(&inherited),
        (Label::direct_low(true).inherited(false), true)
    );
    let incoming = root.join("incoming");
    fs::write(&incoming, b"private low file").unwrap();
    opened(&incoming).set_low().unwrap();
    let original = security(&incoming);
    let file = data.join("imported-after-capture");
    fs::rename(incoming, &file).unwrap();
    assert_eq!(security(&file), original);
    restore(&old_format, true).unwrap();
    assert_eq!(security(&file), original);
    assert_eq!(info(&inherited), (empty, false));
}

fn recover_under_edited_parent(interrupt: bool) {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let empty = Label::default();
    opened(&data).restore_label(&empty).unwrap();
    let mut first = start(&root, "first");
    let record = baseline(&root);
    let marker = Marker::new(record.file_stem().unwrap().to_str().unwrap()).unwrap();
    let sid = parse_sid(SID).unwrap();
    let nested = data.join("nested");
    fs::create_dir(&nested).unwrap();
    let file = data.join("before-edit");
    let deep = nested.join("before-edit");
    let independent = data.join("edited-file");
    let unmarked = data.join("no-longer-attributable");
    let inherited = Label::direct_low(true).inherited(false);
    for path in [&file, &deep, &independent, &unmarked] {
        fs::write(path, b"ordinary file").unwrap();
        let obj = opened(path);
        assert_eq!(obj.label().unwrap(), inherited);
        assert!(obj.has_grant(sid.0).unwrap() && marker.present(&obj).unwrap());
    }
    assert!(opened(&unmarked).revoke(sid.0).unwrap());
    marker.clear(&opened(&unmarked)).unwrap();
    opened(&independent).set_low().unwrap();
    let medium: Label = serde_json::from_value(serde_json::json!([
        {"flags":0,"mask":1,"sid":"S-1-16-8192"}
    ]))
    .unwrap();
    opened(&data).restore_label(&medium).unwrap();
    let after = data.join("after-edit");
    fs::write(&after, b"created under non-inheritable Medium").unwrap();
    assert_eq!(opened(&after).label().unwrap(), empty);
    assert!(fixture_process("edited", &root).wait().unwrap().success());
    let saved: crate::acl::rollback::Plan =
        serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    assert_eq!(
        saved.entries.len(),
        1,
        "children must be absent from the baseline"
    );
    assert_eq!(
        saved.entries[0].mic_owner,
        crate::acl::object::MicOwner::Relinquished
    );
    if interrupt {
        first.0.kill().unwrap();
        first.0.wait().unwrap();
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&deep)
            .unwrap();
        assert!(!fixture_process("recover", &root).wait().unwrap().success());
        assert!(record.exists());
        assert_eq!(opened(&data).label().unwrap(), medium);
        assert_eq!(opened(&file).label().unwrap(), empty);
        assert!(marker.present(&opened(&nested)).unwrap());
        drop(held);
    } else {
        fs::write(root.join("first-stop"), b"1").unwrap();
        assert!(first.0.wait().unwrap().success());
        assert!(!record.exists(), "normal exit must finish the restoration");
    }
    for _ in 0..2 {
        assert!(fixture_process("recover", &root).wait().unwrap().success());
        for (path, expected) in [
            (&data, &medium),
            (&file, &empty),
            (&nested, &empty),
            (&deep, &empty),
            (&after, &empty),
            (&independent, &Label::direct_low(false)),
            (&unmarked, &inherited),
        ] {
            let obj = opened(path);
            assert_eq!(&obj.label().unwrap(), expected, "{}", path.display());
            assert!(!obj.has_grant(sid.0).unwrap());
            assert!(!marker.present(&obj).unwrap());
        }
        assert!(!record.exists());
    }
}

#[test]
fn final_release_restores_proven_children_of_an_edited_noninheritable_parent() {
    recover_under_edited_parent(false);
}

#[test]
fn retry_restores_busy_descendant_after_a_parent_relinquishes_its_mic() {
    recover_under_edited_parent(true);
}
