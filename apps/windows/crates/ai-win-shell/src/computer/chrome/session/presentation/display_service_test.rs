use super::*;
use ai_win_relay::RelayState;
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Write},
    net::{Ipv4Addr, TcpListener},
    thread,
    time::Duration,
};

#[test]
fn welcome_and_pref_updates_read_only_the_current_service_settings() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let endpoint = Endpoint::new(&url, "fixture", "synthetic", 1).unwrap();
    let relay = RelayState::new().unwrap();
    relay.set_endpoint(Some(endpoint.clone()));
    let api = Service::new(relay.clone()).unwrap();
    let server = thread::spawn(move || {
        for (language, service) in [("en", "synthetic"), ("zh-CN", "synthetic"), ("en", "old")] {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(&socket);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert_eq!(line.trim(), "GET /v1/settings HTTP/1.1");
            loop {
                line.clear();
                assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
            }
            let body = json!({"settings":{"language":language,"glowEffects":false,"unrelated":"unshared"}}).to_string();
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\nX-Service-Id: {service}\r\nX-Protocol-Version: 1\r\n\r\n{body}", body.len()).unwrap();
        }
    });
    for language in ["en", "zh-CN"] {
        let result = serde_json::to_value(
            Display::read(&api, &endpoint, Locale::English)
                .unwrap()
                .wire(),
        )
        .unwrap();
        assert_eq!(result, json!({"language":language,"glowEffects":false}));
    }
    assert!(Display::read(&api, &endpoint, Locale::English).is_none());
    relay.set_endpoint(None);
    assert!(Display::read(&api, &endpoint, Locale::English).is_none());
    server.join().unwrap();
}
