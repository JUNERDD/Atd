use super::*;
use crate::service_operations::ServiceOperation;

fn request(id: &str) -> Value {
    json!({"type":"capability.call","call":{
        "id":id,"op":"selection.read","consumer":{"kind":"renderer"},"input":{}
    }})
}

impl Fixture {
    async fn operation(&mut self, id: &str) -> ServiceOperation {
        self.send(request(id)).await;
        loop {
            if let Some(call) = self.calls.start(&self.reply, id) {
                return call;
            }
            self.wake.notified().await;
        }
    }
}

#[tokio::test]
async fn deferred_service_operation_leaves_control_live_and_cancel_suppresses_its_reply() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut f = Fixture::connect_with_computer(false).await;
        let pending = f.operation("slow").await;
        let gate = pending.invocation().clone();
        let (resume, wait) = std::sync::mpsc::channel();
        let worker = tokio::task::spawn_blocking(move || {
            wait.recv_timeout(Duration::from_secs(5)).unwrap();
            pending.complete(Ok(json!({"text":"revoked fixture"})));
        });
        assert!(f.calls.start(&f.reply, "slow").is_none());
        let quick = f.operation("other").await;
        quick.complete(Ok(json!({"text":"ready"})));
        let reply = read_json(&mut f.socket).await;
        assert_eq!(
            reply,
            json!({"type":"capability.reply","id":"other","ok":true,"value":{"text":"ready"}})
        );
        assert!(gate.is_active());
        f.send(json!({"type":"capability.cancel","id":"slow"}))
            .await;
        let barrier = f.operation("barrier").await;
        assert!(!gate.is_active());
        resume.send(()).unwrap();
        worker.await.unwrap();
        barrier.deny_hidden_panel();
        let reply = read_json(&mut f.socket).await;
        assert_eq!(reply["id"], "barrier");
        assert_eq!(reply["error"]["code"], "capability_denied");

        drop(f.operation("slow").await);
        let failed = read_json(&mut f.socket).await;
        assert_eq!(failed["id"], "slow");
        assert_eq!(failed["error"]["code"], "failed");
        assert!(!gate.is_active());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn pending_id_cannot_be_settled_by_an_unreadable_call_or_reused_across_connections() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut f = Fixture::connect_with_computer(false).await;
        let invalid = |id: &str| json!({"type":"capability.call","call":{"id":id}});
        f.send(invalid("invalid")).await;
        let answer = read_json(&mut f.socket).await;
        assert_eq!(answer["id"], "invalid");
        assert_eq!(answer["error"]["code"], "bad_request");

        let old = f.operation("same").await;
        f.send(json!({"type":"capability.cancel","id":"same"}))
            .await;
        f.send(invalid("same")).await;
        assert!(matches!(
            f.socket.next().await,
            None | Some(Err(_) | Ok(Message::Close(_)))
        ));
        assert!(!old.is_active());
        f.reconnect().await;
        let current = f.operation("same").await;
        old.complete(Ok(json!({"text":"previous connection"})));
        assert!(current.is_active());
        current.complete(Ok(json!({"text":"new connection"})));
        assert_eq!(
            read_json(&mut f.socket).await["value"]["text"],
            "new connection"
        );

        let cancelled = f.operation("duplicate").await;
        f.send(json!({"type":"capability.cancel","id":"duplicate"}))
            .await;
        f.send(request("duplicate")).await;
        assert!(matches!(
            f.socket.next().await,
            None | Some(Err(_) | Ok(Message::Close(_)))
        ));
        assert!(!cancelled.is_active());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn provider_errors_stay_within_the_service_wire_contract() {
    use ai_win_core::bridge::generated::shell_modules::ShellFailureMessage;

    tokio::time::timeout(Duration::from_secs(10), async {
        let mut f = Fixture::connect_with_computer(false).await;
        for text in ["x".repeat(2001), "😀".repeat(2000), "😀".repeat(2001)] {
            let expected = ShellFailureMessage::try_from(text.clone())
                .map(|value| value.0)
                .unwrap_or_else(|_| "The native operation failed.".into());
            f.operation("error").await.complete(Err(text));
            let reply = read_json(&mut f.socket).await;
            assert_eq!(reply["error"]["message"], expected);
            assert_eq!(reply["error"]["code"], "failed");
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn active_service_operations_bound_admission_and_quit_revokes_every_handle() {
    tokio::time::timeout(Duration::from_secs(12), async {
        let mut f = Fixture::connect_with_computer(false).await;
        let mut held = Vec::new();
        for i in 0..128 {
            held.push(f.operation(&format!("slot-{i}")).await);
        }
        f.send(request("overflow")).await;
        let answer = read_json(&mut f.socket).await;
        assert_eq!(answer["id"], "overflow");
        assert_eq!(answer["error"]["code"], "busy");
        assert!(f.calls.start(&f.reply, "overflow").is_none());
        held.pop().unwrap().busy();
        assert_eq!(read_json(&mut f.socket).await["error"]["code"], "busy");
        held.push(f.operation("overflow").await);

        f.calls.close();
        f.calls.close();
        assert!(held.iter().all(|call| !call.is_active()));
        drop(held);
        // A shell presentation has a distinct reply type and supplies an ordered outbound barrier.
        assert!(
            f.reply
                .send(json!({"type":"shell.presented","id":"last","result":{"shown":false}}))
        );
        assert_eq!(read_json(&mut f.socket).await["id"], "last");
    })
    .await
    .unwrap();
}
