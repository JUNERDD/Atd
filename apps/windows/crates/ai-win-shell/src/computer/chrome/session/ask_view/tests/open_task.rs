use super::*;
use ai_win_relay::Endpoint;

fn queued_open(fixture: &Fixture, link: &Link) -> super::super::super::OpenTaskProof {
    fixture
        .channel
        .receive(
            link,
            K2InboundFrame::AppOpen {
                task_id: Some(TASK.into()),
            },
        )
        .unwrap();
    match fixture.channel.next_prompt().unwrap() {
        Prompt::OpenTask(proof) => proof,
        other => panic!("expected the selected task, got {other:?}"),
    }
}

#[test]
fn opening_an_asked_task_requires_the_same_pairing_service_and_generation() {
    let fixture = Fixture::new();
    let (link, rx) = fixture.connect(&fixture.secret);
    fixture
        .channel
        .receive(&link, ask("open-selected", None, ""))
        .unwrap();
    take(&rx, |frame| frame["t"] == "ask.accepted");

    fixture
        .channel
        .receive(
            &link,
            K2InboundFrame::AppOpen {
                task_id: Some("unrelated-task".into()),
            },
        )
        .unwrap();
    assert!(matches!(fixture.channel.next_prompt(), Some(Prompt::App)));

    let proof = queued_open(&fixture, &link);
    assert_eq!(proof.task, TASK);
    assert!(fixture.channel.validates_open(&proof));

    let endpoint = fixture.backend.endpoint.clone();
    let next = Endpoint::new(endpoint.base_url(), TOKEN, SERVICE, 2).unwrap();
    fixture.channel.relay.set_endpoint(Some(next));
    assert!(!fixture.channel.validates_open(&proof));
    fixture.channel.relay.set_endpoint(Some(endpoint));

    fixture.channel.disconnect_all();
    assert!(!fixture.channel.validates_open(&proof));

    let proof = queued_open(&fixture, &link);
    fixture.channel.closed(&link);
    let (reconnected, _rx) = fixture.connect(&fixture.secret);
    assert!(!fixture.channel.validates_open(&proof));
    let current = queued_open(&fixture, &reconnected);
    assert!(fixture.channel.validates_open(&current));

    fixture.channel.disconnect(INSTALL).unwrap();
    assert!(!fixture.channel.validates_open(&current));
}

#[test]
fn superseded_stop_worker_never_sends_its_cancel_post() {
    use super::super::super::stops::{StopIntent, StopProof};
    use std::{io::ErrorKind, net::TcpListener};

    let fixture = Fixture::new();
    let (link, _rx) = fixture.connect(&fixture.secret);
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    listener.set_nonblocking(true).unwrap();
    let probe = Endpoint::new(
        &format!("http://{}", listener.local_addr().unwrap()),
        TOKEN,
        SERVICE,
        2,
    )
    .unwrap();
    fixture.channel.relay.set_endpoint(Some(probe.clone()));
    let proof = StopProof::new(TASK, FIRST, &link, probe, 0);
    let mut intent = StopIntent::new(proof.clone());
    let live_attempt = intent.begin_dispatch();
    fixture
        .channel
        .inner
        .lock()
        .unwrap()
        .runs
        .stops
        .insert(FIRST.into(), intent);

    fixture.channel.stop_task(proof.clone(), live_attempt + 1);
    assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    fixture.channel.disconnect_all();
    fixture.channel.stop_task(proof, live_attempt);
    assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
}
