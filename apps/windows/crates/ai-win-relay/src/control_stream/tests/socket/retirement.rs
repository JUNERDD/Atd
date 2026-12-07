use super::*;

#[tokio::test]
async fn stopped_client_never_redeclares_while_shell_cleanup_keeps_it_alive() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut fixture = Fixture::connect().await;
        let work = fixture.request("running", "run", "op").await;
        fixture.inbox.close();
        fixture.client.stop();
        assert_eq!(
            work.cancellation().reason(),
            Some(ComputerStop::ShellShutdown)
        );
        assert!(!work.complete(Ok(json!({"kind":"status","records":[]}))));
        assert!(matches!(
            fixture.inbox.drain().as_slice(),
            [ComputerEvent::Disconnected { generation: 1 }]
        ));
        assert!(matches!(
            fixture.socket.next().await,
            None | Some(Err(_) | Ok(Message::Close(_)))
        ));

        // The listener stays open past the original retry delay, as does the client value.
        assert!(
            tokio::time::timeout(Duration::from_millis(750), fixture.listener.accept())
                .await
                .is_err()
        );
        fixture.client.stop();
        assert!(fixture.inbox.drain().is_empty());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn stopped_client_cancels_a_pending_websocket_handshake() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let relay = RelayState::new().unwrap();
        let listener = bind_endpoint(&relay, 1).await;
        let (events, mut received) = mpsc::unbounded_channel();
        let client =
            ControlStreamClient::start(&relay, ControlAnnouncements::default(), move |event| {
                let _ = events.send(event);
            });
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = [0_u8; 1];
        socket.read_exact(&mut request).await.unwrap();
        assert_eq!(&request, b"G");
        client.stop();

        // No handshake response has been sent, so a disconnect here must come from the stop.
        let mut rest = Vec::new();
        socket.read_to_end(&mut rest).await.unwrap();
        assert!(matches!(
            received.try_recv(),
            Err(mpsc::error::TryRecvError::Disconnected)
        ));
        assert!(
            tokio::time::timeout(Duration::from_millis(750), listener.accept())
                .await
                .is_err()
        );
        client.stop();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn queued_observation_is_cancelled_on_backpressured_socket_and_reply_ids_can_be_reused() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut fixture = Fixture::connect().await;
        let work = fixture.request("observed", "run", "op").await;
        let signal = work.cancellation().clone();
        const BODY_BYTES: usize = 16 * 1024 * 1024;
        assert!(work.progress(json!({"fixture":"x".repeat(BODY_BYTES)})));
        let mut header = [0_u8; 14];
        fixture.socket.get_mut().read_exact(&mut header).await.unwrap();
        assert_eq!(header[..2], [0x81, 0xff]);
        let body = u64::from_be_bytes(header[2..10].try_into().unwrap());
        assert!(body > BODY_BYTES as u64);

        let sample = || json!({"kind":"screenContext","sources":[{"base64":"fixture-pixels"}]});
        assert!(work.complete_observation(sample(), Arc::new(|| true)));
        fixture.send(json!({"type":"computer.cancel","runId":"run","operationId":"op","reason":"revoked"})).await;
        assert_eq!(
            tokio::task::spawn_blocking(move || signal.wait_timeout(Duration::from_secs(2))).await.unwrap(),
            Some(ComputerStop::Service(ComputerCancelReason::Revoked))
        );
        // Resume reading after the cancellation has reached the request's original generation.
        let mut progress = fixture.socket.get_mut().take(body);
        assert_eq!(tokio::io::copy(&mut progress, &mut tokio::io::sink()).await.unwrap(), body);
        let refused = read_json(&mut fixture.socket).await;
        assert_eq!(refused["reply"]["requestId"], "observed");
        assert_eq!(refused["reply"]["error"]["code"], "cancelled");
        assert!(refused["reply"].get("value").is_none());
        assert!(!refused.to_string().contains("fixture-pixels"));

        let previous = fixture.request("previous", "run", "op").await;
        fixture.reconnect().await;
        assert_eq!(read_json(&mut fixture.socket).await["type"], "computer.hello");
        assert!(!previous.complete_observation(sample(), Arc::new(|| panic!("stale guard"))));
        let current = fixture.request("previous", "run", "op").await;
        assert!(current.complete_observation(sample(), Arc::new(|| true)));
        let delivered = read_json(&mut fixture.socket).await;
        assert_eq!(delivered["reply"]["requestId"], "previous");
        assert_eq!(delivered["reply"]["value"], sample());
    })
    .await
    .unwrap();
}
