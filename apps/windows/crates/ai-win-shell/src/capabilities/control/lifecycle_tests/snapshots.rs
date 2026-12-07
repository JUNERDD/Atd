use super::*;

fn status(attention: usize) -> Value {
    json!({"type":"status","running":1,"attention":attention})
}

fn activity(revision: usize) -> Value {
    json!({"type":"task.activity","snapshot":{
        "serviceId":"fixture-service","epoch":2,"revision":revision,"hostState":"unavailable","runs":[]
    }})
}

#[tokio::test]
async fn full_old_generation_does_not_drop_the_new_connections_initial_frames() {
    tokio::time::timeout(Duration::from_secs(10), async {
        use ServiceConnectionChange::{Connected, Disconnected};
        let mut service = Service::start();
        let mut old_socket = service.connect(1).await;
        let (inbox, receive) = Inbox::new(Calls::default(), false, Arc::new(|| {}));
        receive(service.next().await);
        let seen = RefCell::new(Vec::new());
        inbox.drain(
            |event| seen.borrow_mut().push(connection(event)),
            |_, _| unreachable!(),
        );
        assert_eq!(*seen.borrow(), [Connected(1)]);

        for index in 0..FRAME_CAPACITY {
            let frame = presentation(&format!("old-{index}"));
            receive(service.frame(&mut old_socket, frame).await);
        }

        let mut socket = service.connect(2).await;
        receive(service.next().await); // Generation 1 ended.
        receive(service.next().await); // Generation 2 connected.
        let initial = [status(2), activity(0), presentation("new-panel")];
        for frame in &initial {
            receive(service.frame(&mut socket, frame.clone()).await);
        }

        let mut delivered = Vec::new();
        inbox.drain(
            |event| seen.borrow_mut().push(connection(event)),
            |frame, reply| {
                assert_eq!(reply.generation(), 2);
                assert_eq!(
                    *seen.borrow(),
                    [Connected(1), Disconnected(1), Connected(2)]
                );
                delivered.push(frame.clone());
                if frame["type"] == "shell.present" {
                    assert!(reply.send(
                        json!({"type":"shell.presented","id":frame["id"],"result":{"shown":true}})
                    ));
                }
            },
        );
        assert_eq!(delivered, initial);
        assert_eq!(
            read(&mut socket).await,
            json!({"type":"shell.presented","id":"new-panel","result":{"shown":true}})
        );
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn full_rpc_queue_keeps_only_the_latest_status_and_activity() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut service = Service::start();
        let mut socket = service.connect(1).await;
        let (inbox, receive) = Inbox::new(Calls::default(), false, Arc::new(|| {}));
        receive(service.next().await);
        let mut expected = Vec::new();
        for index in 0..FRAME_CAPACITY {
            let frame = capability_call(&format!("call-{index}"));
            receive(service.frame(&mut socket, frame.clone()).await);
            expected.push(frame);
        }
        for index in 0..65 {
            receive(service.frame(&mut socket, status(index)).await);
            receive(service.frame(&mut socket, activity(index)).await);
        }
        receive(service.frame(&mut socket, capability_call("full")).await);
        let busy = read(&mut socket).await;
        assert_eq!(busy["id"], "full");
        assert_eq!(busy["error"]["code"], "busy");

        let announced = Cell::new(false);
        let mut received = Vec::new();
        inbox.drain(
            |event| {
                assert_eq!(connection(event), ServiceConnectionChange::Connected(1));
                announced.set(true);
            },
            |frame, reply| {
                assert!(announced.get());
                assert_eq!(reply.generation(), 1);
                received.push(frame.clone());
            },
        );
        expected.extend([status(64), activity(64)]);
        assert_eq!(received, expected);
    })
    .await
    .unwrap();
}
