use super::super::recovery::Kind;
use super::*;
use crate::computer::process::local_process;
use ai_win_chrome_host::{
    identity::BrowserIdentity,
    k2::{ConnId, K2InboundFrame, K2OutboundFrame},
};
use ai_win_core::capabilities::arbiter::DeviceResource;
use serde_json::json;
use std::{
    path::PathBuf,
    process::{Command, Stdio},
    sync::Mutex,
};

const PROOF: &str = "35adc775663317829406855d4acfc9ab28de7af23dd6eff38f6941da4b443834";
const CONN: &str = "e817a7889df3c92894eeff97f93ec4fe6d70250df0976ca9a265657532aeea596";

fn journal_path(root: &std::path::Path) -> PathBuf {
    root.join("fixture-app")
        .join("ChromeCapture")
        .join("pending.json")
}

fn journal(root: &std::path::Path) -> Journal {
    Journal::at(journal_path(root))
}

fn channel(journal: Journal) -> Channel {
    let devices = DeviceArbiter::default();
    let captures = Captures::open(journal, &devices);
    Channel {
        relay: ai_win_relay::RelayState::new().unwrap(),
        devices,
        api: None,
        wake: Arc::new(|| {}),
        preferences: Default::default(),
        inner: Mutex::new(Inner {
            store: None,
            hosts: ("failed", Vec::new()),
            folder: Default::default(),
            profiles: Default::default(),
            prompts: Default::default(),
            cooldown: None,
            refresh_generation: 0,
            runs: super::super::runs::Runs {
                captures,
                ..Default::default()
            },
            renewals: Default::default(),
            authorization_generation: 0,
        }),
    }
}

fn fixture_profile(
    id: &str,
    process: Arc<HeldProcess>,
    tx: mpsc::SyncSender<K2OutboundFrame>,
) -> Profile {
    Profile {
        id: id.into(),
        browser: "Fixture Chrome",
        process,
        build: None,
        paired: true,
        publisher: BrowserIdentity {
            label: "Fixture Chrome",
            vendor: "fixture",
            fingerprint: "a".repeat(64),
        },
        selected_capture: true,
        tx,
        confirmation: None,
    }
}

fn busy(channel: &Channel) -> bool {
    channel
        .devices
        .claim(&[DeviceResource::ScreenCapture])
        .is_err()
}

fn stage(channel: &Channel, profile: Profile) {
    let (sender, _) = oneshot::channel();
    let lease = channel
        .devices
        .claim(&[DeviceResource::ScreenCapture])
        .unwrap();
    let record = Recorded::new(CONN, "fixture", "operation", PROOF, Kind::Capture, &profile);
    let mut state = channel.inner.lock().unwrap();
    state.runs.captures.insert(
        CONN.into(),
        Capture::new(
            "run".into(),
            "operation".into(),
            "fixture".into(),
            profile.id.clone(),
            profile.process.clone(),
            lease,
            sender,
        ),
    );
    let conn = ConnId::new(CONN).unwrap();
    let frames = [
        K2OutboundFrame::CdpOpen {
            conn: conn.clone(),
            selection: None,
        },
        K2OutboundFrame::Cdp {
            conn,
            msg: "{}".into(),
        },
    ];
    state
        .runs
        .captures
        .dispatch(CONN, &profile.tx, frames, record)
        .unwrap();
    state.profiles.insert("fixture".into(), profile);
}

fn link(id: &str, install: &str) -> Link {
    Link {
        id: id.into(),
        install: install.into(),
    }
}

fn settled(proof: &str) -> K2InboundFrame {
    K2InboundFrame::CdpSettled {
        conn: ConnId::new(CONN).unwrap(),
        proof: proof.into(),
    }
}

fn receipt(channel: &Channel, connection: &str, install: &str) {
    channel.capture_frame(&link(connection, install), settled(PROOF));
    channel.reap_captures();
}

#[test]
fn cancelled_capture_retains_lease_across_disconnect_until_trusted_browser_receipt() {
    let temp = tempfile::tempdir().unwrap();
    let journal = journal(temp.path());
    let channel = channel(journal.clone());
    let process = Arc::new(local_process(std::process::id()).unwrap());
    let (tx, rx) = mpsc::sync_channel(8);
    stage(
        &channel,
        fixture_profile("original", process.clone(), tx.clone()),
    );
    assert!(journal.read().unwrap().is_some());
    channel.stop_capture(CONN);
    for expected in ["cdp.open", "cdp", "cdp.close"] {
        assert_eq!(rx.try_recv().unwrap().frame_type(), expected);
    }
    assert!(busy(&channel));
    channel.closed(&link("original", "fixture"));
    channel.reap_captures();
    assert!(busy(&channel));
    channel.inner.lock().unwrap().profiles.insert(
        "fixture".into(),
        fixture_profile("reconnected", process, tx),
    );
    receipt(&channel, "original", "fixture");
    assert!(busy(&channel));
    receipt(&channel, "reconnected", "fixture");
    assert!(!busy(&channel));
    assert!(journal.read().unwrap().is_none());
}

#[test]
fn shell_restart_recovers_before_native_capture_and_requires_matching_terminal_receipt() {
    let temp = tempfile::tempdir().unwrap();
    let journal = journal(temp.path());
    let process = Arc::new(local_process(std::process::id()).unwrap());
    let (tx, _rx) = mpsc::sync_channel(8);
    let first = channel(journal.clone());
    stage(
        &first,
        fixture_profile("first-shell", process.clone(), tx.clone()),
    );
    let disk = std::fs::read_to_string(journal_path(temp.path())).unwrap();
    assert!(disk.contains("stop_commitment"));
    assert!(!disk.contains(PROOF));
    let content: Value = serde_json::from_str(&disk).unwrap();
    assert!(
        content.get("url").is_none()
            && content.get("pixels").is_none()
            && content.get("secret").is_none()
    );
    drop(first);

    let resumed = channel(journal.clone());
    // This is the same arbiter that WGC, native and other browser paths claim from.
    assert!(busy(&resumed));
    resumed.reap_captures();
    assert!(busy(&resumed));
    assert!(
        resumed
            .devices
            .claim(&[DeviceResource::ForegroundInput])
            .is_ok()
    );
    let mut peer = fixture_profile("new-shell", process, tx);
    peer.paired = false;
    peer.publisher.fingerprint = "b".repeat(64);
    resumed
        .inner
        .lock()
        .unwrap()
        .profiles
        .insert("fixture".into(), peer);
    receipt(&resumed, "new-shell", "fixture");
    assert!(busy(&resumed));
    resumed
        .inner
        .lock()
        .unwrap()
        .profiles
        .get_mut("fixture")
        .unwrap()
        .publisher
        .fingerprint = "a".repeat(64);
    receipt(&resumed, "new-shell", "different-installation");
    assert!(busy(&resumed));

    resumed.capture_frame(&link("new-shell", "fixture"), settled(&"0".repeat(64)));
    resumed.reap_captures();
    assert!(busy(&resumed));
    receipt(&resumed, "new-shell", "fixture");
    assert!(!busy(&resumed));
    assert!(journal.read().unwrap().is_none());
    assert!(!busy(&channel(journal)));
}

#[test]
fn recovery_clears_when_the_recorded_process_really_exits() {
    let temp = tempfile::tempdir().unwrap();
    let journal = journal(temp.path());
    let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
        .join("System32")
        .join("cmd.exe");
    let mut child = Command::new(system)
        .args(["/d", "/q", "/c", "set /p atd_fixture="])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let process = Arc::new(local_process(child.id()).unwrap());
    let (tx, _rx) = mpsc::sync_channel(8);
    let first = channel(journal.clone());
    stage(&first, fixture_profile("first-shell", process, tx));
    drop(first);

    drop(child.stdin.take());
    child.wait().unwrap();
    let resumed = channel(journal.clone());
    resumed.reap_captures();
    assert!(!busy(&resumed));
    assert!(journal.read().unwrap().is_none());
}

#[test]
fn absent_record_leaves_native_paths_available_and_corruption_is_fail_closed() {
    let temp = tempfile::tempdir().unwrap();
    let journal = journal(temp.path());
    assert!(!busy(&channel(journal.clone())));
    let pending = journal_path(temp.path());
    std::fs::create_dir_all(pending.parent().unwrap()).unwrap();
    std::fs::write(pending, b"invalid captured operation").unwrap();
    let resumed = channel(journal);
    resumed.reap_captures();
    assert!(busy(&resumed));
    assert!(
        resumed
            .devices
            .claim(&[DeviceResource::ForegroundInput])
            .is_ok()
    );
}

#[test]
fn pairing_rechecks_publisher_at_acceptance_and_after_rotation() {
    let temp = tempfile::tempdir().unwrap();
    let channel = Arc::new(channel(journal(temp.path())));
    channel.inner.lock().unwrap().store =
        Some(super::super::Store::at(temp.path().into()).unwrap());
    channel.relay.set_endpoint(Some(
        ai_win_relay::Endpoint::new(
            "http://127.0.0.1:30999",
            "fixture-token",
            "fixture-service",
            1,
        )
        .unwrap(),
    ));
    let process = Arc::new(local_process(std::process::id()).unwrap());
    let (tx, _frames) = mpsc::sync_channel(20);
    let original = fixture_profile("original", process.clone(), tx.clone()).publisher;
    let mut replacement = original.clone();
    replacement.fingerprint = "b".repeat(64);
    let hello: K2InboundFrame = serde_json::from_value(json!({
        "v":1,"t":"hello","installationId":"fixture","extensionVersion":"0.1.0",
        "flavor":super::super::hello::FLAVOR,"chromeVersion":"134.0","fileAccess":false,
        "selectedCapture":1,"profile":{"label":"Fixture"}
    }))
    .unwrap();
    let pair = || K2InboundFrame::PairRequest {
        code: "ABCD".into(),
    };
    let first = channel
        .connect(hello.clone(), original.clone(), process.clone(), tx.clone())
        .unwrap();
    channel.receive(&first, pair()).unwrap();
    channel.confirm("fixture", &first.id, "ABCD", Some(false));
    assert!(!channel.trusted_browser(&original));
    channel.closed(&first);
    channel.inner.lock().unwrap().cooldown = None;
    let second = channel
        .connect(
            hello.clone(),
            replacement.clone(),
            process.clone(),
            tx.clone(),
        )
        .unwrap();
    channel.receive(&second, pair()).unwrap();
    channel.confirm("fixture", &second.id, "ABCD", Some(true));
    assert!(channel.trusted_browser(&replacement));
    assert!(channel.ready());
    assert!(channel.verify_publisher(&original).is_err());
    let renewal = channel.inner.lock().unwrap().renewals[original.vendor].clone();
    channel.confirm_renewal(&renewal).unwrap();
    assert!(!channel.link_current(&second));
    assert!(!channel.ready());
    assert!(channel.receive(&second, pair()).is_err());
    assert!(!channel.pair_alive("fixture", &second.id, "ABCD"));
    channel.closed(&second);
    assert!(channel.connect(hello, replacement, process, tx).is_err());
}
