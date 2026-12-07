use super::*;

#[test]
fn permits_only_the_approved_initial_document_without_committed_source() {
    let headers = Headers::new();
    let mut request = Request {
        uri: "ai-app://renderer/",
        method: "GET",
        headers: &headers,
        source: "about:blank",
        entering_page: true,
        document: true,
    };
    assert!(matches!(request.renderer(), Ok(Target::Asset(_))));
    request.uri = "ai-app://renderer/v1/status";
    assert_eq!(request.renderer().unwrap_err(), 403);
    request.uri = "ai-app://renderer/index.html";
    request.entering_page = false;
    assert_eq!(request.renderer().unwrap_err(), 403);
}

#[test]
fn routes_user_apps_only_to_the_hosts_registered_backend() {
    let app = UserAppContent::plugin_surface("a.plugin", "example", "web".into()).unwrap();
    let headers = Headers::from([
        ("origin".into(), app.origin().into()),
        ("x-ai-relay".into(), "1".into()),
    ]);
    let mut request = Request {
        uri: "ai-userapp://a.plugin/api/run?mode=on",
        method: "POST",
        headers: &headers,
        source: "ai-userapp://a.plugin/",
        entering_page: false,
        document: false,
    };
    let Target::UserAppApi { path, query } = request.user_app(&app).unwrap() else {
        panic!("expected application API");
    };
    assert_eq!(path, "/v1/plugins/a.plugin/surfaces/example/api/run");
    assert_eq!(query.as_deref(), Some("mode=on"));
    request.uri = "ai-userapp://b.plugin/api/run";
    assert_eq!(request.user_app(&app).unwrap_err(), 403);

    let headers = Headers::from([("sec-fetch-site".into(), "same-origin".into())]);
    let events = Request {
        uri: "ai-userapp://a.plugin/api/events",
        method: "GET",
        headers: &headers,
        ..request
    };
    assert!(matches!(
        events.user_app(&app),
        Ok(Target::UserAppApi { path, .. }) if path == "/v1/plugins/a.plugin/surfaces/example/events"
    ));
    assert_eq!(
        Request {
            headers: &Headers::new(),
            ..events
        }
        .user_app(&app)
        .unwrap_err(),
        403
    );
}

#[test]
fn authenticates_renderer_reads_and_writes_only_with_a_same_origin_initiator() {
    let cases = [
        ("GET", None, Some("same-origin"), false, true),
        ("GET", None, Some("same-origin"), true, true),
        ("HEAD", None, Some("same-origin"), false, true),
        ("POST", Some(RENDERER_ORIGIN), None, true, true),
        (
            "POST",
            Some(RENDERER_ORIGIN),
            Some("same-origin"),
            true,
            true,
        ),
        (
            "POST",
            Some(RENDERER_ORIGIN),
            Some("same-origin"),
            false,
            false,
        ),
        ("POST", None, None, true, false),
        ("GET", None, None, false, false),
        ("GET", None, None, true, false),
        ("GET", None, Some("same-site"), false, false),
        ("GET", None, Some("none"), false, false),
        ("GET", Some("null"), Some("same-origin"), false, false),
        (
            "GET",
            Some(RENDERER_ORIGIN),
            Some("cross-site"),
            false,
            false,
        ),
    ];
    for (method, origin, site, marked, allowed) in cases {
        let headers = [
            ("origin", origin),
            ("sec-fetch-site", site),
            ("x-ai-relay", marked.then_some("1")),
        ]
        .into_iter()
        .filter_map(|(key, value)| Some((key.to_owned(), value?.to_owned())))
        .collect();
        let result = Request {
            uri: "ai-app://renderer/v1/resources/fixture",
            method,
            headers: &headers,
            source: "ai-app://renderer/",
            entering_page: false,
            document: false,
        }
        .renderer();
        if allowed {
            assert!(matches!(result, Ok(Target::RendererApi(..))));
        } else {
            assert_eq!(result.unwrap_err(), 403);
        }
    }
}
