use super::*;
use crate::acl::object::LowSource;
use std::os::windows::fs::OpenOptionsExt;

fn opened(path: &Path) -> Object {
    Object::open_for_update(path, true, false).unwrap().unwrap()
}

fn explicit_label(sid: &str, flags: u32) -> Label {
    serde_json::from_value(serde_json::json!([{"sid":sid,"flags":flags,"mask":1}])).unwrap()
}

enum Edit {
    Medium,
    DirectoryFlags,
    InheritedFile,
    MediumThenLow,
    AfterCapture,
}

fn shared_edit(edit: Edit, first_exits: bool) {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let target = data.join("ordinary");
    match edit {
        Edit::Medium | Edit::MediumThenLow | Edit::AfterCapture => {
            fs::write(&target, b"pre-existing").unwrap()
        }
        Edit::DirectoryFlags => fs::create_dir(&target).unwrap(),
        Edit::InheritedFile => {}
    }
    let first = start(&root, "first");
    if matches!(edit, Edit::InheritedFile) {
        fs::write(&target, b"created during first lease").unwrap();
    }
    let second = start(&root, "second");
    let object = opened(&target);
    for sid in [SID, SECOND] {
        assert!(object.has_grant(parse_sid(sid).unwrap().0).unwrap());
    }
    let (source, new_label) = match edit {
        Edit::Medium | Edit::MediumThenLow | Edit::AfterCapture => {
            (LowSource::Direct, explicit_label("S-1-16-8192", 0))
        }
        // Same Low SID and mask. The user now allows only file descendants to inherit.
        Edit::DirectoryFlags => (LowSource::Direct, explicit_label("S-1-16-4096", 1)),
        Edit::InheritedFile => (LowSource::Inherited, Label::direct_low(false)),
    };
    assert_eq!(
        object.label().unwrap().low_source(object.directory()),
        Some(source)
    );
    if matches!(edit, Edit::AfterCapture) {
        assert!(
            fixture_process("edit-after-capture", &root)
                .wait()
                .unwrap()
                .success()
        );
        assert_eq!(object.label().unwrap(), new_label);
    } else {
        object.restore_label(&new_label).unwrap();
    }
    let inherited = target.join("created-under-edited-directory");
    if matches!(edit, Edit::DirectoryFlags) {
        fs::write(&inherited, b"independent inheritance").unwrap();
        assert_eq!(
            opened(&inherited).label().unwrap(),
            new_label.inherited(false)
        );
    }
    let remains_edited = |expected: &Label| {
        assert_eq!(&object.label().unwrap(), expected);
        assert!(!object.has_grant(parse_sid(THIRD).unwrap().0).unwrap());
    };
    let refused = |expected: &Label| {
        assert!(fixture_process("edited", &root).wait().unwrap().success());
        remains_edited(expected);
    };
    if !matches!(edit, Edit::AfterCapture) {
        refused(&new_label);
    }
    let new_label = if matches!(edit, Edit::MediumThenLow | Edit::AfterCapture) {
        // The refusal persisted the observed external edit. A later independent write of the
        // original temporary bit pattern still belongs to the host after guardian restart.
        object.set_low().unwrap();
        Label::direct_low(false)
    } else {
        new_label
    };
    let (mut early, mut last, name) = if first_exits {
        (first, second, "first")
    } else {
        (second, first, "second")
    };
    fs::write(root.join(format!("{name}-stop")), b"1").unwrap();
    assert!(early.0.wait().unwrap().success());
    refused(&new_label);
    last.0.kill().unwrap();
    last.0.wait().unwrap();
    for _ in 0..2 {
        assert!(fixture_process("recover", &root).wait().unwrap().success());
        remains_edited(&new_label);
    }
    for sid in [SID, SECOND] {
        assert!(!object.has_grant(parse_sid(sid).unwrap().0).unwrap());
    }
    if matches!(edit, Edit::DirectoryFlags) {
        assert_eq!(
            opened(&inherited).label().unwrap(),
            new_label.inherited(false)
        );
    }
    assert!(
        fs::read_dir(root.join("atd-sandbox-recovery-v1"))
            .unwrap()
            .next()
            .is_none()
    );
}

#[test]
fn shared_admission_and_crash_recovery_preserve_explicit_medium() {
    shared_edit(Edit::Medium, true);
}

#[test]
fn shared_admission_and_crash_recovery_preserve_edited_directory_inheritance() {
    shared_edit(Edit::DirectoryFlags, false);
}

#[test]
fn shared_admission_distinguishes_a_new_explicit_low_from_the_inherited_file_label() {
    shared_edit(Edit::InheritedFile, true);
}

#[test]
fn observed_host_label_ownership_survives_a_later_matching_low_and_restart() {
    shared_edit(Edit::MediumThenLow, false);
}

#[test]
fn grant_time_drift_is_also_persisted_before_the_new_lease_is_refused() {
    shared_edit(Edit::AfterCapture, false);
}

#[test]
fn shared_admission_retries_after_a_busy_import_without_claiming_its_mic() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let outside = root.join("outside");
    fs::write(&outside, b"host data").unwrap();
    let medium = explicit_label("S-1-16-8192", 0);
    opened(&outside).restore_label(&medium).unwrap();
    let original_dacl = security(&outside).1;
    let mut first = start(&root, "first");
    let imported = data.join("imported");
    fs::rename(outside, &imported).unwrap();
    assert_eq!(security(&imported), (medium.clone(), original_dacl.clone()));
    assert!(
        fixture_process("locked-import", &root)
            .wait()
            .unwrap()
            .success()
    );
    assert_eq!(security(&imported), (medium.clone(), original_dacl.clone()));
    // A marker is placed ahead of granting a SID. Retry must also work after interruption
    // at that point: a marker does not prove the helper ever wrote this object's MIC.
    let baseline = fs::read_dir(root.join("atd-sandbox-recovery-v1"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension().is_some_and(|ext| ext == "baseline"))
        .unwrap();
    let marker =
        crate::acl::object::Marker::new(baseline.file_stem().unwrap().to_str().unwrap()).unwrap();
    marker.place(&opened(&imported)).unwrap();
    let mut second = start(&root, "second");
    let object = opened(&imported);
    assert!(object.has_grant(parse_sid(SECOND).unwrap().0).unwrap());
    assert_eq!(object.label().unwrap(), medium);
    check_sids(&data, true, true);
    fs::write(root.join("first-stop"), b"1").unwrap();
    assert!(first.0.wait().unwrap().success());
    fs::write(root.join("second-stop"), b"1").unwrap();
    assert!(second.0.wait().unwrap().success());
    assert_eq!(security(&imported), (medium, original_dacl));
    assert!(!baseline.exists());
}

#[test]
fn pre_group_record_retry_preserves_a_subsequent_low_on_released_identities() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let data = root.join("data");
    fs::create_dir(&data).unwrap();
    let released = data.join("released");
    let busy = data.join("busy");
    fs::write(&released, b"released").unwrap();
    fs::write(&busy, b"busy").unwrap();
    // Use the real, private journal reader and old on-disk schema. These files have only
    // the lease's allow ACE, just as before introduction of group markers.
    assert!(fixture_process("recover", &root).wait().unwrap().success());
    let mut entries = Vec::new();
    let sid = parse_sid(SID).unwrap();
    for path in [&data, &released, &busy] {
        let object = opened(path);
        let label = object.label().unwrap();
        assert!(label.low_source(object.directory()).is_none());
        entries.push(serde_json::json!({"path":path,"id":object.id(),"label":label}));
        object.grant(sid.0, true).unwrap();
        object.set_low().unwrap();
    }
    let record = root.join("atd-sandbox-recovery-v1/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json");
    crate::acl::journal::publish(
        &record,
        &serde_json::json!({
            "sid": SID, "captured": 0, "entries": entries,
            "roots": [{"id":opened(&data).id(),"path":data,"write":true}]
        }),
    )
    .unwrap();
    let lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&busy)
        .unwrap();
    assert!(!fixture_process("recover", &root).wait().unwrap().success());
    assert!(record.exists());
    for path in [&data, &released] {
        let object = opened(path);
        assert!(!object.has_grant(sid.0).unwrap());
        assert!(
            object
                .label()
                .unwrap()
                .low_source(object.directory())
                .is_none()
        );
        object.set_low().unwrap();
    }
    drop(lock);
    for _ in 0..2 {
        assert!(fixture_process("recover", &root).wait().unwrap().success());
        for path in [&data, &released] {
            let object = opened(path);
            assert!(!object.has_grant(sid.0).unwrap());
            assert_eq!(
                object.label().unwrap(),
                Label::direct_low(object.directory())
            );
        }
    }
    assert!(!record.exists());
    assert!(!opened(&busy).has_grant(sid.0).unwrap());
}
