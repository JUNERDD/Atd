use super::*;
use std::{cell::Cell, fs};

#[test]
fn oversized_recording_copy_can_cancel_and_retry_without_leaking_partial_file() {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("source.mp4");
    let target = directory.path().join("result.mp4");
    let file = File::create(&source).unwrap();
    let size = super::super::model::ATTACHMENT_LIMIT + 1;
    file.set_len(size).unwrap();
    drop(file);

    let calls = Cell::new(0);
    let cancelled = prepare_copy(open_source(&source).unwrap(), &target, "mp4", || {
        calls.set(calls.get() + 1);
        calls.get() < 8
    });
    assert!(matches!(cancelled, Err(Failure::Cancelled)));
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    assert_eq!(source.metadata().unwrap().len(), size);
    assert!(!target.exists());

    let staged = prepare_copy(open_source(&source).unwrap(), &target, "mp4", || true).unwrap();
    assert!(!target.exists());
    let path = staged.commit(|| true).unwrap();
    assert_eq!(path.metadata().unwrap().len(), size);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
}

#[test]
fn existing_file_and_a_racing_target_keep_their_original_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("source.png");
    let target = directory.path().join("result.png");
    fs::write(&source, b"synthetic capture").unwrap();
    fs::write(&target, b"prior content").unwrap();

    let prepared = prepare_copy(open_source(&source).unwrap(), &target, "png", || true);
    assert!(matches!(prepared, Err(Failure::Conflict)));
    assert_eq!(fs::read(&target).unwrap(), b"prior content");
    fs::remove_file(&target).unwrap();

    let prepared = prepare_copy(open_source(&source).unwrap(), &target, "png", || true).unwrap();
    fs::write(&target, b"created during copy").unwrap();
    assert_eq!(prepared.commit(|| true), Err(Failure::Conflict));
    assert_eq!(fs::read(&target).unwrap(), b"created during copy");
    assert_eq!(fs::read(&source).unwrap(), b"synthetic capture");
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
}

#[test]
fn revoked_commit_and_invalid_targets_leave_only_the_source() {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("source.png");
    let target = directory.path().join("result.png");
    fs::write(&source, b"synthetic capture").unwrap();
    for path in [
        directory.path().join("missing/report.png"),
        PathBuf::from("relative.png"),
    ] {
        let prepared = prepare_copy(open_source(&source).unwrap(), &path, "png", || true);
        assert!(matches!(prepared, Err(Failure::Destination)));
    }
    let wrong_extension = directory.path().join("report.html");
    let prepared = prepare_copy(
        open_source(&source).unwrap(),
        &wrong_extension,
        "png",
        || true,
    );
    assert!(matches!(prepared, Err(Failure::Extension)));

    let mut verified = open_source(&source).unwrap();
    let mut prefix = [0; 9];
    verified.read_exact(&mut prefix).unwrap();
    let prepared = prepare_copy(verified, &target, "png", || true).unwrap();
    #[cfg(not(windows))]
    assert_eq!(
        fs::read(prepared.file.path()).unwrap(),
        b"synthetic capture"
    );
    assert_eq!(prepared.commit(|| false), Err(Failure::Cancelled));
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    assert!(!target.exists());
    assert_eq!(fs::read(&source).unwrap(), b"synthetic capture");
}

#[test]
fn a_slow_cancelled_worker_releases_its_single_slot_when_done() {
    let first = CopySlot::take().unwrap();
    assert!(matches!(CopySlot::take(), Err(Failure::Busy)));
    drop(first);
    assert!(CopySlot::take().is_ok());
}

#[cfg(windows)]
#[test]
fn reparse_folder_cannot_receive_recovery_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source.png");
    let real = dir.path().join("destination");
    let alias = dir.path().join("alias");
    fs::write(&source, b"synthetic capture").unwrap();
    fs::create_dir(&real).unwrap();
    let status = std::process::Command::new("cmd")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(&alias)
        .arg(&real)
        .status()
        .unwrap();
    assert!(
        status.success(),
        "fallback fixture needs a local NTFS junction"
    );
    let path = alias.join("report.png");
    assert!(matches!(
        prepare_copy(open_source(&source).unwrap(), &path, "png", || true),
        Err(Failure::Destination)
    ));
    assert!(fs::read_dir(real).unwrap().next().is_none());
}

#[cfg(windows)]
#[test]
fn staged_capture_denies_reads_until_saved() {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("original.png");
    let destination = directory.path().join("public.png");
    let content = b"synthetic confirmed screenshot";
    fs::write(&source, content).unwrap();
    let staged = prepare_copy(open_source(&source).unwrap(), &destination, "png", || true).unwrap();
    assert!(File::open(staged.file.path()).is_err());
    let saved = staged.commit(|| true).unwrap();
    assert_eq!(fs::read(saved).unwrap(), content);
}
