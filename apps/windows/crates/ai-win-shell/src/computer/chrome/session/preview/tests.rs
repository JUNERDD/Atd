use super::super::super::store::Store;
use super::super::{Profile, runs::Tab, scroll::Observed};
use super::*;
use crate::computer::process::local_process;
use ai_win_chrome_host::identity::BrowserIdentity;
use ai_win_relay::{Endpoint, RelayState};
use serde_json::json;
use std::{
    sync::{Mutex, mpsc},
    time::Duration,
};

pub(in super::super) fn fixture() -> (Arc<Channel>, Value, Value, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::at(dir.path().to_owned()).unwrap();
    let publisher = BrowserIdentity {
        vendor: "fixture-browser",
        label: "Fixture Browser",
        fingerprint: "a".repeat(64),
    };
    store.trust_selected(&publisher).unwrap();
    let process = Arc::new(local_process(std::process::id()).unwrap());
    let relay = RelayState::new().unwrap();
    let endpoint = Endpoint::new("http://127.0.0.1:19437", "fixture", "fixture", 5).unwrap();
    relay.set_endpoint(Some(endpoint.clone()));
    let reference = json!({"id":"target","engine":"chrome","bindingId":"binding","bindingRevision":1,
        "browser":{"profileId":"install","contextId":"channel","pageId":"page"}});
    let devices = ai_win_core::capabilities::arbiter::DeviceArbiter::default();
    let mut runs = super::super::runs::Runs {
        captures: super::super::captures::Captures::open(
            super::super::recovery::Journal::at(
                dir.path().join("synthetic-app/ChromeCapture/pending.json"),
            ),
            &devices,
        ),
        ..Default::default()
    };
    assert!(runs.asks.connection(5, true));
    runs.active.insert(
        "run".into(),
        Run {
            installation: "install".into(),
            connection: "channel".into(),
            task: "task".into(),
            endpoint,
            auth_generation: 2,
            tab: Some(Tab {
                id: 7,
                url: "https://preview.invalid/".into(),
                target: Some("page".into()),
                visible: true,
            }),
            until: Instant::now() + Duration::from_secs(30),
            binding: Some(json!({"bindingId":"binding","revision":1})),
            target: Some(reference.clone()),
            observations: [
                Observed::new("first", &json!("12345678-1234-1234-1234-123456789012")).unwrap(),
            ]
            .into_iter()
            .collect(),
            stopping: false,
        },
    );
    let profile = Profile {
        id: "channel".into(),
        browser: publisher.label,
        publisher,
        process,
        build: None,
        paired: true,
        selected_capture: true,
        tx: mpsc::sync_channel(1).0,
        confirmation: None,
    };
    let channel = Arc::new(Channel {
        relay,
        devices,
        api: None,
        wake: Arc::new(|| {}),
        preferences: Default::default(),
        inner: Mutex::new(Inner {
            store: Some(store),
            hosts: ("fixture", Vec::new()),
            folder: Default::default(),
            profiles: [("install".to_owned(), profile)].into_iter().collect(),
            prompts: Default::default(),
            cooldown: None,
            refresh_generation: 0,
            runs,
            renewals: Default::default(),
            authorization_generation: 2,
        }),
    });
    (
        channel,
        json!({"taskId":"task","runId":"run","observationRefId":"first"}),
        reference,
        dir,
    )
}

#[test]
fn an_in_use_channel_refuses_preview_without_waiting() {
    let (channel, env, reference, _dir) = fixture();
    let guard = channel.preview_guard(&env, &reference).unwrap();
    assert!(guard());
    let lock = channel.inner.lock().unwrap();
    let worker_guard = guard.clone();
    let (tx, rx) = mpsc::channel();
    let check = std::thread::spawn(move || tx.send(worker_guard()).unwrap());
    let result = rx.recv_timeout(Duration::from_secs(1));
    drop(lock);
    check.join().unwrap();
    assert!(!result.unwrap());
    drop(channel);
    assert!(!guard());
}

#[test]
fn preview_controls_stay_bound_to_the_original_live_page_and_observation() {
    let (channel, mut env, reference, _dir) = fixture();
    let guard = channel.preview_guard(&env, &reference).unwrap();
    assert!(guard());
    env["observationRefId"] = json!("other");
    assert!(channel.preview_guard(&env, &reference).is_none());
    channel
        .inner
        .lock()
        .unwrap()
        .runs
        .active
        .get_mut("run")
        .unwrap()
        .observations
        .push_back(Observed::new("other", &json!("12345678-1234-1234-1234-123456789012")).unwrap());
    assert!(!guard());
    let latest = channel.preview_guard(&env, &reference).unwrap();
    assert!(latest());
    channel
        .inner
        .lock()
        .unwrap()
        .runs
        .active
        .get_mut("run")
        .unwrap()
        .tab
        .as_mut()
        .unwrap()
        .visible = false;
    assert!(!latest());
    assert!(channel.preview_guard(&env, &reference).is_none());
}

#[test]
fn preview_rejects_lost_pairing_control_channel_and_expired_grants() {
    let (channel, env, reference, _dir) = fixture();
    let guard = channel.preview_guard(&env, &reference).unwrap();
    {
        let mut state = channel.inner.lock().unwrap();
        assert!(state.runs.asks.connection(5, false));
    }
    assert!(!guard());
    {
        let mut state = channel.inner.lock().unwrap();
        assert!(state.runs.asks.connection(6, true));
        state.profiles.get_mut("install").unwrap().paired = false;
    }
    assert!(channel.preview_guard(&env, &reference).is_none());
    {
        let mut state = channel.inner.lock().unwrap();
        state.profiles.get_mut("install").unwrap().paired = true;
        state.runs.active.get_mut("run").unwrap().until = Instant::now();
    }
    assert!(channel.preview_guard(&env, &reference).is_none());
}
