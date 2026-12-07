use super::*;
use crate::acl::tests::fixture_process;
use std::fs;
use std::{
    thread,
    time::{Duration, Instant},
};

#[test]
fn interrupted_profile_creation_reclaims_only_the_reserved_profile() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut guardian = fixture_process("profile", root);
    let deadline = Instant::now() + Duration::from_secs(30);
    while !root.join("ready").exists() && Instant::now() < deadline {
        assert!(guardian.try_wait().unwrap().is_none());
        thread::sleep(Duration::from_millis(20));
    }
    let ready = root.join("ready").exists();
    guardian.kill().unwrap();
    guardian.wait().unwrap();
    assert!(ready);
    let records = root.join("atd-sandbox-recovery-v1");
    let intent = fs::read_dir(&records)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension() == Some(OsStr::new("profile")))
        .unwrap();
    let base = intent.with_extension("");
    let id = base
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .strip_prefix("profile-")
        .unwrap();
    let name = profile_name(id);
    struct Cleanup(Vec<u16>);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            // SAFETY: the child created this single fresh, temporary test profile.
            unsafe { DeleteAppContainerProfile(self.0.as_ptr()) };
        }
    }
    let _cleanup = Cleanup(name.clone());
    let reservation: Reservation =
        serde_json::from_reader(journal::read_record(&intent).unwrap()).unwrap();
    // Rewind only this fixture's success receipt to model an interrupted Create call.
    fs::remove_file(base.with_extension("owned")).unwrap();
    assert!(matches_creation(&name, &reservation).unwrap());
    let foreign = Reservation {
        nonce: random_id().unwrap(),
    };
    fs::write(&intent, serde_json::to_vec(&foreign).unwrap()).unwrap();
    assert!(fixture_process("recover", root).wait().unwrap().success());
    // A name collision with a different creation nonce cannot authorize deleting a profile.
    assert_eq!(create(&name, &foreign).unwrap_err(), already_exists());
    assert!(matches_creation(&name, &reservation).unwrap());
    journal::publish(&intent, &reservation).unwrap();
    assert!(fixture_process("recover", root).wait().unwrap().success());
    assert!(!intent.exists());
    // S_OK for the same name proves recovery removed our profile. Clean up this new test profile.
    let sid = create(&name, &reservation).unwrap();
    // SAFETY: The just-completed create returned this SID and created this exact temporary profile.
    unsafe {
        FreeSid(sid);
        assert_eq!(DeleteAppContainerProfile(name.as_ptr()), 0);
    }
}
