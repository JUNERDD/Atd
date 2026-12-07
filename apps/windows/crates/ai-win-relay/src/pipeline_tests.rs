use ai_win_core::relay::{csp, headers::Headers, path::NormalizedPath};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

use crate::{
    Endpoint, RelayState,
    api_relay::ShellRoute,
    assets::{RendererSource, user_asset},
    request_gate::{self, Target, UserAppContent},
    response::{Body, Response},
};

fn endpoint(listener: &TcpListener) -> Endpoint {
    Endpoint::new(
        &format!("http://{}", listener.local_addr().unwrap()),
        "fixture-session",
        "fixture-service",
        1,
    )
    .unwrap()
}

async fn read_http_body(response: Response) -> Vec<u8> {
    match response.body {
        Body::Bytes(body) => body,
        Body::Upstream(stream) => stream.bytes().await.unwrap().to_vec(),
        Body::File(mut file) => {
            use tokio::io::AsyncReadExt;
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).await.unwrap();
            bytes
        }
        Body::Empty => Vec::new(),
    }
}

#[tokio::test]
async fn authenticated_relay_refreshes_the_manifest_and_replays_once() {
    let service = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = RelayState::new().unwrap();
    let owner = endpoint(&service);
    relay.set_endpoint(Some(owner.clone()));
    let server = tokio::spawn(async move {
        for (index, expected) in [
            "GET /v1/admin/routes HTTP/1.1",
            "GET /v1/read?query=one HTTP/1.1",
            "GET /v1/admin/routes HTTP/1.1",
            "GET /v1/read?query=one HTTP/1.1",
            "GET /v1/tasks/task/views/call HTTP/1.1",
            "GET /v1/apps/fixture/events HTTP/1.1",
        ]
        .into_iter()
        .enumerate()
        {
            let (stream, _) = service.accept().await.unwrap();
            let mut stream = BufReader::new(stream);
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            assert_eq!(line.trim_end(), expected);
            let mut headers = Headers::new();
            loop {
                line.clear();
                stream.read_line(&mut line).await.unwrap();
                if line.trim().is_empty() {
                    break;
                }
                let (name, value) = line.trim_end().split_once(':').unwrap();
                headers.insert(name.into(), value.trim().into());
            }
            assert_eq!(headers["authorization"], "Bearer fixture-session");
            assert!(!headers.contains_key("cookie"));
            assert!(!headers.contains_key("sec-fetch-site"));
            let (status, extra, body) = match index {
                0 | 2 => {
                    let epoch = if index == 0 { 1 } else { 2 };
                    (
                        "200 OK",
                        "",
                        format!(
                            r#"{{"epoch":{epoch},"routes":[{{"method":"GET","pathPattern":"/v1/read","exposure":"renderer"}}]}}"#
                        ),
                    )
                }
                1 => {
                    assert_eq!(headers["x-relay-epoch"], "1");
                    ("409 Conflict", "x-relay-epoch-current: 2\r\n", "{}".into())
                }
                3 => {
                    assert_eq!(headers["x-relay-epoch"], "2");
                    assert_eq!(headers["accept"], "application/json");
                    assert_eq!(headers["range"], "bytes=0-13");
                    ("200 OK", "", r#"{"ready":true}"#.into())
                }
                4 => (
                    "404 Not Found",
                    "content-type: text/html; charset=utf-8\r\n",
                    "Missing view".into(),
                ),
                _ => (
                    "200 OK",
                    "content-type: text/event-stream\r\n",
                    "data: ready\n\n".into(),
                ),
            };
            let response = format!(
                "HTTP/1.1 {status}\r\nConnection: close\r\nx-service-id: fixture-service\r\nx-protocol-version: 1\r\n{extra}Content-Length: {}\r\n\r\n{body}",
                body.len(),
            );
            stream
                .get_mut()
                .write_all(response.as_bytes())
                .await
                .unwrap();
        }
    });
    let headers = Headers::from([
        ("cookie".into(), "test".into()),
        ("accept".into(), "application/json".into()),
        ("range".into(), "bytes=0-13".into()),
        ("sec-fetch-site".into(), "same-origin".into()),
    ]);
    let policy = request_gate::Request {
        uri: "ai-app://renderer/v1/read?query=one",
        method: "GET",
        headers: &headers,
        source: "ai-app://renderer/",
        entering_page: false,
        document: false,
    };
    let Target::RendererApi(path, query) = policy.renderer().unwrap() else {
        panic!("expected renderer route");
    };
    let response = relay
        .forward(&owner, "GET", &path, query.as_deref(), &headers, Vec::new())
        .await;
    assert_eq!(response.status, 200);
    assert!(response.authenticated);
    assert_eq!(response.headers["content-security-policy"], csp::API);
    assert_eq!(read_http_body(response).await, br#"{"ready":true}"#);

    let denied = relay
        .forward(
            &owner,
            "GET",
            &NormalizedPath::parse("/v1/admin/routes").unwrap(),
            None,
            &Headers::new(),
            Vec::new(),
        )
        .await;
    assert_eq!(denied.status, 403);
    assert!(!denied.authenticated);
    let envelope: serde_json::Value =
        serde_json::from_slice(&read_http_body(denied).await).unwrap();
    assert_eq!(envelope["error"]["code"], "forbidden");

    let view = request_gate::Request {
        uri: "ai-view://view/task/call",
        document: true,
        ..policy
    };
    let Target::View(document) = view.renderer().unwrap() else {
        panic!("expected view");
    };
    let response = relay
        .shell_route(
            &owner,
            ShellRoute::View {
                path: document.service_path(),
                head_only: false,
            },
        )
        .await;
    assert_eq!(response.status, 404);
    assert_eq!(
        response.headers["content-type"],
        "text/plain; charset=utf-8"
    );
    assert_eq!(response.headers["content-security-policy"], csp::API);

    let app = UserAppContent::app("fixture", "web".into()).unwrap();
    let events = request_gate::Request {
        uri: "ai-userapp://fixture/api/events",
        method: "GET",
        headers: &headers,
        source: "ai-userapp://fixture/",
        entering_page: false,
        document: false,
    };
    let Target::UserAppApi { path, query } = events.user_app(&app).unwrap() else {
        panic!("expected application events");
    };
    let response = relay
        .shell_route(
            &owner,
            ShellRoute::AppApi {
                path: &path,
                query: query.as_deref(),
                headers: &headers,
                body: None,
            },
        )
        .await;
    assert_eq!(response.headers["content-type"], "text/event-stream");
    assert_eq!(read_http_body(response).await, b"data: ready\n\n");
    server.await.unwrap();
}

#[tokio::test]
async fn release_renderer_and_user_app_read_their_own_file_root() {
    let root = std::env::temp_dir().join(format!("atd-relay-test-{}", std::process::id()));
    tokio::fs::create_dir_all(&root).await.unwrap();
    tokio::fs::write(root.join("index.html"), "<!doctype html>")
        .await
        .unwrap();
    let content = UserAppContent::app("fixture", root.clone())
        .unwrap()
        .with_entry("index.html")
        .unwrap();
    assert_eq!(content.app_id(), "fixture");
    assert_eq!(content.entry_url(), "ai-userapp://fixture/index.html");
    let headers = Headers::new();
    let policy = request_gate::Request {
        uri: "ai-app://renderer/",
        method: "GET",
        headers: &headers,
        source: "ai-app://renderer/",
        entering_page: false,
        document: true,
    };
    let Target::Asset(asset) = policy.renderer().unwrap() else {
        panic!("expected renderer file");
    };
    let relay = RelayState::new().unwrap();
    let response = RendererSource::Bundle(root.clone())
        .asset(&relay, asset, "GET", &headers)
        .await;
    assert_eq!(
        response.headers["content-security-policy"],
        csp::renderer(None)
    );
    assert_eq!(read_http_body(response).await, b"<!doctype html>");
    let entry = content.entry_url();
    let policy = request_gate::Request {
        uri: &entry,
        source: content.origin(),
        ..policy
    };
    let Target::Asset(asset) = policy.user_app(&content).unwrap() else {
        panic!("expected app file");
    };
    let response = user_asset(content.web_root(), &asset, "GET").await;
    assert_eq!(response.headers["content-security-policy"], csp::USER_APP);
    assert!(read_http_body(response.without_body()).await.is_empty());
    tokio::fs::write(
        root.join("image.svg"),
        "<svg xmlns='http://www.w3.org/2000/svg'/>",
    )
    .await
    .unwrap();
    let svg = request_gate::Request {
        uri: "ai-userapp://fixture/image.svg",
        document: true,
        ..policy
    };
    let Target::Asset(asset) = svg.user_app(&content).unwrap() else {
        panic!("expected SVG");
    };
    let response = user_asset(content.web_root(), &asset, "GET").await;
    assert_eq!(response.status, 200);
    assert_eq!(response.headers["content-type"], "image/svg+xml");
    assert_eq!(response.headers["content-security-policy"], csp::USER_APP);
    tokio::fs::remove_dir_all(root).await.unwrap();

    let unreachable = "http://127.0.0.1:1";
    let origin = ai_win_core::relay::dev_rules::LoopbackOrigin::parse(unreachable).unwrap();
    // Query rejection precedes I/O.
    let invalid = request_gate::Request {
        uri: "ai-app://renderer/logo?raw",
        source: "ai-app://renderer/",
        ..policy
    };
    let Target::Asset(asset) = invalid.renderer().unwrap() else {
        panic!("expected file");
    };
    assert_eq!(
        RendererSource::DevServer(origin)
            .asset(&relay, asset, "GET", &headers)
            .await
            .status,
        403
    );
}

mod socket;

#[tokio::test]
async fn revoked_listener_ownership_stops_authenticated_requests_before_connecting() {
    let service = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = RelayState::new().unwrap();
    let endpoint = endpoint(&service).with_owner_check(std::sync::Arc::new(|| false));
    relay.set_endpoint(Some(endpoint.clone()));
    assert!(!endpoint.owner_is_current());
    let response = relay
        .forward(
            &endpoint,
            "GET",
            &NormalizedPath::parse("/v1/read").unwrap(),
            None,
            &Headers::new(),
            Vec::new(),
        )
        .await;
    assert_eq!(response.status, 503);
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(25), service.accept())
            .await
            .is_err()
    );
}
