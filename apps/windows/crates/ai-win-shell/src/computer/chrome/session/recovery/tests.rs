use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, mpsc},
    thread,
};

use super::super::captures::Captures;
use super::*;
use serde_json::json;

const INSTALL: &str = "synthetic-install";
const CONN: &str = "a38ff2178edb404e8a90e958d33d6e127710711c31125d73512389965dd661ed";
const PROOF: &str = "3b86db43f04f8e59b5dad93bbb35ff45408f8d1d8b663fd146a11f287325bc63";

fn edition(root: &Path, id: &str) -> PathBuf {
    root.join(id).join("ChromeCapture").join("pending.json")
}

fn profile(
    pid: u32,
) -> (
    Profile,
    mpsc::Receiver<ai_win_chrome_host::k2::K2OutboundFrame>,
) {
    let (tx, rx) = mpsc::sync_channel(4);
    let process = identity::HeldProcess::open(pid, &identity::current_sid().unwrap()).unwrap();
    (
        Profile {
            id: "synthetic-connection".into(),
            browser: "Fixture Chrome",
            publisher: identity::BrowserIdentity {
                vendor: "fixture",
                label: "Fixture Chrome",
                fingerprint: "b".repeat(64),
            },
            process: Arc::new(process),
            build: None,
            paired: true,
            selected_capture: true,
            tx,
            confirmation: None,
        },
        rx,
    )
}

fn record(profile: &Profile, operation: &str) -> Recorded {
    Recorded::new(CONN, INSTALL, operation, PROOF, Kind::Capture, profile)
}

fn busy(devices: &DeviceArbiter) -> bool {
    devices.claim(&[DeviceResource::ScreenCapture]).is_err()
}

#[test]
fn standby_reload_discovers_previous_edition_legacy_record_after_startup() {
    let temp = tempfile::tempdir().unwrap();
    let dev = edition(temp.path(), "com.junerdd.ai.dev");
    let release = edition(temp.path(), "com.junerdd.ai");
    let journal = Journal::at_pair(release, dev.clone());
    let devices = DeviceArbiter::default();
    let mut standby = Captures::open(journal, &devices);
    assert!(!busy(&devices));

    let origin = Journal::at(dev);
    let (identity, _rx) = profile(std::process::id());
    origin.publish(&record(&identity, "legacy-dev")).unwrap();
    // The record on disk keeps the old version-one schema. Its directory identifies the edition.
    assert!(origin.read().unwrap().is_some());
    standby.reload_recovery(&devices).unwrap();
    assert!(busy(&devices));
    standby.reload_recovery(&devices).unwrap();
    assert!(busy(&devices));
    drop(standby);
    assert!(!busy(&devices));
}

#[test]
fn mixed_legacy_records_only_accept_a_receipt_in_the_originating_edition() {
    let temp = tempfile::tempdir().unwrap();
    let dev = edition(temp.path(), "com.junerdd.ai.dev");
    let release = edition(temp.path(), "com.junerdd.ai");
    let own = Journal::at(dev.clone());
    let foreign = Journal::at(release.clone());
    let (local, own_rx) = profile(std::process::id());
    own.publish(&record(&local, "own-dev")).unwrap();

    let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/cmd.exe");
    let mut child = Command::new(system)
        .args(["/d", "/q", "/c", "set /p atd_capture_fixture="])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let (other, other_rx) = profile(child.id());
    foreign.publish(&record(&other, "foreign-release")).unwrap();

    let devices = DeviceArbiter::default();
    let both = Journal::at_pair(dev, release);
    let mut recovered = Recovery::open(&both, &devices).unwrap().unwrap();
    assert!(busy(&devices));
    assert!(!recovered.receipt(CONN, INSTALL, &other, PROOF));
    assert!(!recovered.poll(&both, &BTreeMap::from([(INSTALL.to_owned(), other)])));
    assert!(other_rx.try_recv().is_err());
    assert!(!recovered.poll(&both, &BTreeMap::from([(INSTALL.to_owned(), local)])));
    assert_eq!(
        own_rx.try_recv().unwrap().to_value(),
        json!({"v":1,"t":"cdp.close","conn":CONN})
    );

    let (matching, _) = profile(std::process::id());
    assert!(recovered.receipt(CONN, INSTALL, &matching, PROOF));
    assert!(!recovered.poll(&both, &BTreeMap::new()));
    assert!(own.read().unwrap().is_none());
    assert!(foreign.read().unwrap().is_some());
    assert!(busy(&devices));

    drop(child.stdin.take());
    child.wait().unwrap();
    let until = Instant::now() + Duration::from_secs(3);
    while !recovered.poll(&both, &BTreeMap::new()) {
        assert!(Instant::now() < until);
        thread::sleep(Duration::from_millis(20));
    }
    drop(recovered);
    assert!(foreign.read().unwrap().is_none());
    assert!(!busy(&devices));
}
