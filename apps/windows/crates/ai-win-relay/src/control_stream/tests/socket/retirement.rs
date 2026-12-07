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
