use super::*;
use atd_install::authenticode::hold;
use std::os::windows::io::FromRawHandle;
use windows::{
    Win32::System::Threading::{CreateMutexW, OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE},
    core::HSTRING,
};
fn gate_name(root: &Path) -> HSTRING {
    HSTRING::from(format!(
        r"Local\Atd.InheritanceFixture.{}",
        root.file_name().unwrap().to_string_lossy()
    ))
}

use std::{
    fs::{self, OpenOptions},
    path::PathBuf,
    process::Command,
    thread,
    time::{Duration, Instant},
};

const NAME: &str = "updater::handoff::tests::verified_handles_survive_originating_process";
const TARGET: &str = "ATD_UPDATE_HANDLE_TEST_TEMP";

#[test]
fn verified_handles_survive_originating_process() {
    let exe = std::env::current_exe().unwrap();
    if let Some(root) = std::env::var_os(TARGET) {
        let root = PathBuf::from(root);
        let package = root.join("packages/update.nupkg");
        match File::create_new(root.join("origin")) {
            Ok(_) => {
                let parent = package.parent().unwrap();
                let mut locks = vec![directory(&root).unwrap(), directory(parent).unwrap()];
                locks.push(hold(&package).unwrap());
                // SAFETY: Dedicated test mutex has no production name. The wrapper owns the returned handle.
                let gate = unsafe {
                    OwnedHandle::from_raw_handle(
                        CreateMutexW(None, false, &gate_name(&root)).unwrap().0,
                    )
                };
                spawn(&exe, &["--exact".as_ref(), NAME.as_ref()], &locks, &gate).unwrap();
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                fs::write(root.join("ready"), []).unwrap();
                await_event(|| root.join("consume").is_file());
                assert_eq!(fs::read(package).unwrap(), b"verified original bytes");
                fs::write(root.join("consumed"), []).unwrap();
            }
            Err(e) => panic!("{e}"),
        }
        return;
    }

    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let dir = root.join("packages");
    fs::create_dir(&dir).unwrap();
    let file = dir.join("update.nupkg");
    fs::write(&file, b"verified original bytes").unwrap();
    let origin = Command::new(exe)
        .args(["--exact", NAME])
        .env(TARGET, &root)
        .status()
        .unwrap();
    assert!(origin.success());
    await_event(|| root.join("ready").is_file());
    // SAFETY: A successful probe borrows no other process handle and is closed immediately.
    let gate_active = || unsafe {
        OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, &gate_name(&root))
            .map(|h| drop(OwnedHandle::from_raw_handle(h.0)))
            .is_ok()
    };
    assert!(gate_active());
    // The originating process has exited, and only the new consumer holds these shares.
    for result in [
        OpenOptions::new().write(true).open(&file).map(drop),
        fs::rename(&file, dir.join("swapped.nupkg")),
        fs::remove_file(&file),
        fs::rename(&dir, root.join("swapped")),
    ] {
        let error = result.unwrap_err();
        assert!(matches!(error.raw_os_error(), Some(5 | 32)), "{error}");
    }
    fs::write(root.join("consume"), []).unwrap();
    await_event(|| root.join("consumed").is_file());
    await_event(|| OpenOptions::new().write(true).open(&file).is_ok());
    fs::rename(dir, root.join("swapped")).unwrap();
    await_event(|| !gate_active());
}

fn await_event(mut observed: impl FnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(30);
    while !observed() {
        assert!(
            Instant::now() < until,
            "Timed out waiting for the updater handle fixture"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn empty_directory_handle_alone_denies_rename_until_drop() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().canonicalize().unwrap().join("empty");
    let moved = temp.path().join("moved");
    fs::create_dir(&dir).unwrap();
    let handle = directory(&dir).unwrap();
    let denied = fs::rename(&dir, &moved).unwrap_err();
    assert!(matches!(denied.raw_os_error(), Some(5 | 32)), "{denied}");
    drop(handle);
    fs::rename(dir, moved).unwrap();
}
