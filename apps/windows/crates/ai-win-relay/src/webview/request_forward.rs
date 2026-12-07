use ai_win_core::relay::headers::Headers;

use super::request_body::RequestBody;
use crate::{
    Endpoint, RelayState, RendererSource, UserAppContent,
    api_relay::ShellRoute,
    assets,
    request_gate::{MAX_RENDERER_BODY, MAX_USER_APP_BODY, Target},
    response::Response,
};

#[derive(Debug, Clone)]
pub(crate) enum Page {
    Renderer(RendererSource),
    UserApp(UserAppContent),
}

impl Page {
    pub fn origin(&self) -> &str {
        match self {
            Self::Renderer(_) => ai_win_core::relay::path::RENDERER_ORIGIN,
            Self::UserApp(app) => app.origin(),
        }
    }
}

pub(crate) async fn fetch(
    relay: &RelayState,
    page: &Page,
    target: Target,
    method: &str,
    headers: Headers,
    body: Option<RequestBody>,
    endpoint: Option<&Endpoint>,
) -> Response {
    if let Target::Asset(asset) = target {
        let response = match page {
            Page::Renderer(source) => source.asset(relay, asset, method, &headers).await,
            Page::UserApp(app) => assets::user_asset(app.web_root(), &asset, method).await,
        };
        return if method == "HEAD" {
            response.without_body()
        } else {
            response
        };
    }
    let Some(endpoint) = endpoint else {
        return Response::unavailable(relay.unavailable());
    };
    let limit = if matches!(page, Page::Renderer(_)) {
        MAX_RENDERER_BODY
    } else {
        MAX_USER_APP_BODY
    };
    let bytes = match body {
        Some(body) => match body.read(relay, limit).await {
            Ok(bytes) => Some(bytes),
            Err(code) => return Response::error(code),
        },
        None => None,
    };
    match target {
        Target::RendererApi(path, query) => {
            relay
                .forward(
                    endpoint,
                    method,
                    &path,
                    query.as_deref(),
                    &headers,
                    bytes.unwrap_or_default(),
                )
                .await
        }
        Target::UserAppApi { path, query } => {
            relay
                .shell_route(
                    endpoint,
                    ShellRoute::AppApi {
                        path: &path,
                        query: query.as_deref(),
                        headers: &headers,
                        body: bytes,
                    },
                )
                .await
        }
        Target::View(document) => {
            relay
                .shell_route(
                    endpoint,
                    ShellRoute::View {
                        path: document.service_path(),
                        head_only: method == "HEAD",
                    },
                )
                .await
        }
        Target::Asset(_) => unreachable!(),
    }
}
