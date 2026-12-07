mod open_task;
mod picks;
mod recovery_gate;
mod service;

use ai_win_chrome_host::k2::{K2Ask, K2InboundFrame, K2OutboundFrame};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource, Lease};
use ai_win_relay::RelayState;
use serde_json::{Value, json};
use service::ServiceFixture;
use std::{
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

use super::super::{
    Channel, Inner, Link, Prompt, Store, captures::Captures, hello, identity, recovery::Journal,
};
use crate::capabilities::{client::Service, shell_modules::ServiceConnectionChange};

const INSTALL: &str = "ask-fixture-install";
const TASK: &str = "fixture-task";
const FIRST: &str = "fixture-first";
const SECOND: &str = "fixture-second";
const TOKEN: &str = "fixture-local-request";
const SERVICE: &str = "fixture-service";

struct Fixture {
    channel: Arc<Channel>,
    backend: ServiceFixture,
    browser: identity::BrowserIdentity,
    secret: String,
    _dir: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self::with_recovery_conflict(false).0
    }

    fn with_recovery_conflict(conflict: bool) -> (Self, Option<Lease>) {
        let backend = ServiceFixture::start();
        let relay = RelayState::new().unwrap();
        relay.set_endpoint(Some(backend.endpoint.clone()));
        let dir = tempfile::tempdir().unwrap();
        let browser = identity::BrowserIdentity {
            vendor: "fixture",
            label: "Fixture",
            fingerprint: "a".repeat(64),
        };
        let mut store = Store::at(dir.path().to_owned()).unwrap();
        let secret = store.pair(INSTALL, &browser, super::super::now()).unwrap();
        let devices = DeviceArbiter::default();
        let (captures, existing) = if conflict {
            let pending = dir.path().join("edition/ChromeCapture/pending.json");
            std::fs::create_dir_all(pending.parent().unwrap()).unwrap();
            std::fs::write(&pending, b"fixture cannot know if Chrome stopped").unwrap();
            let existing = devices.claim(&[DeviceResource::ScreenCapture]).unwrap();
            (
                Captures::open(Journal::at(pending), &devices),
                Some(existing),
            )
        } else {
            (Captures::default(), None)
        };
        let channel = Arc::new(Channel {
            relay: relay.clone(),
            devices,
            api: Some(Service::new(relay).unwrap()),
            wake: Arc::new(|| {}),
            preferences: Default::default(),
            inner: Mutex::new(Inner {
                store: Some(store),
                hosts: ("installed", Vec::new()),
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
        });
        channel.connection_changed(ServiceConnectionChange::Connected(1));
        (
            Self {
                channel,
                backend,
                browser,
                secret,
                _dir: dir,
            },
            existing,
        )
    }

    fn connect(&self, secret: &str) -> (Link, mpsc::Receiver<K2OutboundFrame>) {
        let (tx, rx) = mpsc::sync_channel(64);
        let held =
            identity::HeldProcess::open(std::process::id(), &identity::current_sid().unwrap())
                .unwrap();
        let hello: K2InboundFrame = serde_json::from_value(json!({
            "v":1,"t":"hello","installationId":INSTALL,"extensionVersion":"0.1.0",
            "flavor":hello::FLAVOR,"chromeVersion":"134.0","fileAccess":false,
            "secret":secret,"selectedCapture":1,"profile":{"label":"Fixture"}
        }))
        .unwrap();
        let link = self
            .channel
            .connect(hello, self.browser.clone(), Arc::new(held), tx)
            .unwrap();
        (link, rx)
    }

    fn activity(&self, generation: u64, rev: u64, run: &str, status: &str) {
        self.channel.receive_activity(generation, &json!({
            "serviceId": SERVICE, "epoch":1,"revision":rev,
            "runs":[{"taskId":TASK,"runId":run,"status":status,"title":"Real fixture task",
                "reply":{"text":"A live reply","clipped":false},"step":"responding",
                "requests":if status == "awaiting_input" { json!([{"opaque":"private request"}]) } else { json!([]) }
            }]
        }));
    }
}

fn take(rx: &mpsc::Receiver<K2OutboundFrame>, matches: impl Fn(&Value) -> bool) -> Value {
    let until = Instant::now() + Duration::from_secs(3);
    loop {
        let next = rx
            .recv_timeout(until.saturating_duration_since(Instant::now()))
            .unwrap()
            .to_value();
        if matches(&next) {
            return next;
        }
    }
}

fn ask_payload(id: &str, task: Option<&str>, page: &str) -> K2Ask {
    K2Ask {
        request_id: id.into(),
        tab_id: 1,
        url: page.into(),
        title: "Selected page".into(),
        text: "A selected question".into(),
        task_id: task.map(str::to_owned),
        elements: None,
        own_input: None,
    }
}

fn ask(id: &str, task: Option<&str>, page: &str) -> K2InboundFrame {
    K2InboundFrame::Ask(Box::new(ask_payload(id, task, page)))
}

fn view(rx: &mpsc::Receiver<K2OutboundFrame>, run: &str, status: &str) -> Value {
    take(rx, |frame| {
        frame["t"] == "runs"
            && frame["runs"].as_array().is_some_and(|rows| {
                rows.iter()
                    .any(|row| row["runId"] == run && row["status"] == status)
            })
    })
}

#[test]
fn selected_ask_uses_real_http_ledger_and_activity_without_computer_frames() {
    let fixture = Fixture::new();
    let (link, rx) = fixture.connect(&fixture.secret);
    fixture
        .channel
        .receive(&link, ask("question-one", None, ""))
        .unwrap();
    assert_eq!(take(&rx, |v| v["t"] == "ask.accepted")["runId"], FIRST);
    view(&rx, FIRST, "working");
    fixture.activity(1, 1, FIRST, "awaiting_input");
    let attention = view(&rx, FIRST, "attention");
    assert_eq!(attention["runs"][0]["requests"], json!([]));
    assert_eq!(attention["runs"][0]["result"]["text"], "A live reply");
    fixture
        .channel
        .receive(
            &link,
            K2InboundFrame::AppOpen {
                task_id: Some(TASK.into()),
            },
        )
        .unwrap();
    assert!(matches!(
        fixture.channel.next_prompt(),
        Some(Prompt::OpenTask(proof)) if proof.task == TASK
    ));
    fixture
        .channel
        .receive(&link, ask("premature", Some(TASK), ""))
        .unwrap();
    assert_eq!(
        take(&rx, |v| v["t"] == "ask.failed")["requestId"],
        "premature"
    );

    fixture.activity(1, 2, FIRST, "completed");
    view(&rx, FIRST, "done");
    fixture.channel.poll_asks();
    take(&rx, |v| {
        v["runs"][0]["result"]["text"] == "The settled answer"
    });

    fixture
        .channel
        .receive(&link, ask("question-two", Some(TASK), ""))
        .unwrap();
    assert_eq!(take(&rx, |v| v["t"] == "ask.accepted")["runId"], SECOND);
    view(&rx, SECOND, "working");
    fixture.activity(1, 2, SECOND, "failed");
    fixture.activity(1, 3, FIRST, "failed");
    assert!(
        rx.try_recv().is_err(),
        "stale activity changed the projection"
    );
    fixture.activity(1, 4, SECOND, "failed");
    let failed = view(&rx, SECOND, "failed");
    assert!(failed["runs"][0].get("result").is_none());
    assert_eq!(failed["runs"][1]["result"]["text"], "The settled answer");
    assert_eq!(fixture.backend.counts(), (2, 1));
    let submitted = fixture.backend.submitted();
    assert!(submitted[0].get("computer").is_none());
    assert_eq!(submitted[1]["taskId"], TASK);
    assert_eq!(submitted[1]["input"]["text"], "A selected question");
    assert!(submitted[1].get("computer").is_none());
}

#[test]
fn selected_ask_reconnects_the_view_but_does_not_restore_the_old_browser_grant() {
    let fixture = Fixture::new();
    let (old, rx) = fixture.connect(&fixture.secret);
    fixture
        .channel
        .receive(&old, ask("with-page", None, "https://example.invalid/"))
        .unwrap();
    assert_eq!(take(&rx, |v| v["t"] == "ask.accepted")["runId"], FIRST);
    assert_eq!(take(&rx, |v| v["t"] == "tab.hand")["tabId"], 1);
    assert_eq!(view(&rx, FIRST, "working")["runs"][0]["tabs"], json!([1]));

    fixture
        .channel
        .connection_changed(ServiceConnectionChange::Disconnected(1));
    view(&rx, FIRST, "disconnected");
    fixture.channel.closed(&old);
    let (current, next) = fixture.connect(&fixture.secret);
    let reconnect = view(&next, FIRST, "disconnected");
    assert_eq!(reconnect["runs"][0]["tabs"], json!([]));
    fixture
        .channel
        .connection_changed(ServiceConnectionChange::Connected(2));
    fixture.activity(1, 10, FIRST, "failed");
    fixture
        .channel
        .receive(&old, ask("stale-connection", Some(TASK), ""))
        .unwrap();
    fixture.activity(2, 1, FIRST, "running");
    let restored = view(&next, FIRST, "working");
    assert_eq!(restored["runs"][0]["tabs"], json!([]));
    fixture
        .channel
        .receive(&current, ask("with-page", None, "https://example.invalid/"))
        .unwrap();
    assert_eq!(take(&next, |v| v["t"] == "ask.accepted")["runId"], FIRST);
    fixture.channel.closed(&current);
    let (_unpaired, denied) = fixture.connect("wrong-secret");
    assert_eq!(take(&denied, |v| v["t"] == "welcome")["paired"], false);
    assert!(denied.try_recv().is_err());
    assert_eq!(fixture.backend.counts(), (1, 0));
}

#[test]
fn accepted_ask_reconciles_from_the_same_service_when_activity_was_missed() {
    let fixture = Fixture::new();
    let (link, rx) = fixture.connect(&fixture.secret);
    fixture
        .channel
        .receive(&link, ask("missing-activity", None, ""))
        .unwrap();
    assert_eq!(take(&rx, |v| v["t"] == "ask.accepted")["runId"], FIRST);
    view(&rx, FIRST, "working");
    fixture.channel.cancel(FIRST, None);
    assert!(
        rx.try_recv().is_err(),
        "device cancellation sent a business update"
    );

    fixture.backend.summary_status("completed");
    fixture.channel.poll_asks();
    view(&rx, FIRST, "done");
    fixture.channel.poll_asks();
    take(&rx, |v| {
        v["runs"][0]["result"]["text"] == "The settled answer"
    });
    assert_eq!(fixture.backend.summary_reads(), 1);
    assert_eq!(fixture.backend.counts(), (1, 1));
}

#[test]
fn completed_ask_retries_a_snapshot_without_its_settled_assistant_message() {
    let fixture = Fixture::new();
    fixture.backend.miss_first_answer();
    let (link, rx) = fixture.connect(&fixture.secret);
    fixture
        .channel
        .receive(&link, ask("retry-reply", None, ""))
        .unwrap();
    take(&rx, |v| v["t"] == "ask.accepted");
    fixture.activity(1, 1, FIRST, "completed");
    view(&rx, FIRST, "done");
    let until = Instant::now() + Duration::from_secs(7);
    while fixture.backend.counts().1 < 2 {
        assert!(Instant::now() < until, "the final answer was never retried");
        fixture.channel.poll_asks();
        std::thread::sleep(Duration::from_millis(20));
    }
    take(&rx, |v| {
        v["runs"][0]["result"]["text"] == "The settled answer"
    });
    assert_eq!(fixture.backend.counts(), (1, 2));
}
