use std::{sync::Arc, time::Duration};

use ai_win_core::relay::{
    headers::{EPOCH_CURRENT, Headers, api_response, upstream_headers},
    path::NormalizedPath,
    route_manifest::{RouteManifest, RouteMatcher, stale_epoch},
};

use crate::{
    endpoint::{Endpoint, RelayState},
    response::{Body, Response},
    view_scheme::view_headers,
};

const MAX_MANIFEST_BYTES: usize = 1024 * 1024;
const MANIFEST_TIMEOUT: Duration = Duration::from_secs(8);
// A normal backend call may use the service's full five-minute deadline before its headers.
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(310);

impl RelayState {
    pub(crate) async fn forward(
        &self,
        endpoint: &Endpoint,
        method: &str,
        path: &NormalizedPath,
        query: Option<&str>,
        headers: &Headers,
        body: Vec<u8>,
    ) -> Response {
        let path_encoded = path.encoded();
        let Ok(http_method) = reqwest::Method::from_bytes(method.as_bytes()) else {
            return Response::error(405);
        };
        let mut matcher = self.matcher(endpoint, None).await;
        for replayed in [false, true] {
            let Some(active) = matcher else {
                return Response::error(503);
            };
            if !active.allows(method, path) {
                return Response::error(403);
            }
            let request = self
                .client
                .request(
                    http_method.clone(),
                    target_url(endpoint.base_url(), &path_encoded, query),
                )
                .body(body.clone());
            let headers = upstream_headers(headers, endpoint.token(), Some(active.epoch()));
            let Ok(upstream) = self.send_authenticated(endpoint, request, headers).await else {
                return Response::error(502);
            };
            let status = upstream.status().as_u16();
            let current = upstream
                .headers()
                .get(EPOCH_CURRENT)
                .and_then(|header| header.to_str().ok());
            if !stale_epoch(status, current, replayed) {
                return finish(upstream, false, method == "HEAD");
            }
            matcher = self.matcher(endpoint, Some(active.epoch())).await;
        }
        unreachable!("the replayed attempt cannot request a replay");
    }

    pub(crate) async fn shell_route(&self, endpoint: &Endpoint, route: ShellRoute<'_>) -> Response {
        let is_view = matches!(route, ShellRoute::View { .. });
        let head_only = matches!(
            route,
            ShellRoute::View {
                head_only: true,
                ..
            }
        );
        let (path, query, method, body, headers) = match route {
            ShellRoute::View { path, .. } => {
                (path, None, reqwest::Method::GET, Vec::new(), Headers::new())
            }
            ShellRoute::AppApi {
                path,
                query,
                body,
                headers,
                ..
            } => (
                path,
                query,
                if body.is_some() {
                    reqwest::Method::POST
                } else {
                    reqwest::Method::GET
                },
                body.unwrap_or_default(),
                upstream_headers(headers, endpoint.token(), None),
            ),
        };
        let builder = self
            .client
            .request(method, target_url(endpoint.base_url(), path, query))
            .body(body);
        match self.send_authenticated(endpoint, builder, headers).await {
            Ok(upstream) => finish(upstream, is_view, head_only),
            Err(()) => Response::error(502),
        }
    }

    async fn matcher(
        &self,
        endpoint: &Endpoint,
        invalid: Option<u64>,
    ) -> Option<Arc<RouteMatcher>> {
        let mut cached = self.manifest.lock().await;
        if let Some((owner, matcher)) = cached.as_ref()
            && owner == endpoint
            && invalid != Some(matcher.epoch())
        {
            return Some(Arc::clone(matcher));
        }
        *cached = None;
        let path = target_url(endpoint.base_url(), "/v1/admin/routes", None);
        let mut upstream = timeout(
            MANIFEST_TIMEOUT,
            self.send_authenticated(endpoint, self.client.get(path), Headers::new()),
        )
        .await
        .ok()?;
        if !upstream.status().is_success() {
            return None;
        }
        let mut bytes = Vec::new();
        timeout(MANIFEST_TIMEOUT, async {
            while let Some(chunk) = upstream.chunk().await.map_err(|_| ())? {
                if bytes.len().saturating_add(chunk.len()) > MAX_MANIFEST_BYTES {
                    return Err(());
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(())
        })
        .await
        .ok()?;
        let manifest: RouteManifest = serde_json::from_slice(&bytes).ok()?;
        let matcher = Arc::new(RouteMatcher::compile(manifest).ok()?);
        *cached = Some((endpoint.clone(), Arc::clone(&matcher)));
        Some(matcher)
    }

    async fn send_authenticated(
        &self,
        endpoint: &Endpoint,
        mut request: reqwest::RequestBuilder,
        mut headers: Headers,
    ) -> Result<reqwest::Response, ()> {
        if self.endpoint().as_ref() != Some(endpoint) || !endpoint.owner_is_current() {
            return Err(());
        }
        let mut auth =
            reqwest::header::HeaderValue::from_str(&format!("Bearer {}", endpoint.token()))
                .map_err(|_| ())?;
        auth.set_sensitive(true);
        request = request.header("authorization", auth);
        headers.remove("authorization");
        for (name, value) in headers {
            request = request.header(name, value);
        }
        let response = timeout(UPSTREAM_TIMEOUT, async {
            request.send().await.map_err(|_| ())
        })
        .await?;
        if !endpoint.owns_response(&response)
            || self.endpoint().as_ref() != Some(endpoint)
            || !endpoint.owner_is_current()
        {
            return Err(());
        }
        Ok(response)
    }
}

#[derive(Debug)]
pub(crate) enum ShellRoute<'a> {
    View {
        path: &'a str,
        head_only: bool,
    },
    AppApi {
        path: &'a str,
        query: Option<&'a str>,
        headers: &'a Headers,
        body: Option<Vec<u8>>,
    },
}

pub(crate) fn target_url(base: &str, path: &str, query: Option<&str>) -> String {
    match query {
        Some(query) => format!("{base}{path}?{query}"),
        None => format!("{base}{path}"),
    }
}

async fn timeout<T>(
    duration: Duration,
    work: impl Future<Output = Result<T, ()>>,
) -> Result<T, ()> {
    tokio::time::timeout(duration, work).await.map_err(|_| ())?
}

fn finish(upstream: reqwest::Response, is_view: bool, head_only: bool) -> Response {
    let service_headers = upstream
        .headers()
        .iter()
        .filter_map(|(key, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (key.as_str().to_owned(), value.to_owned()))
        })
        .collect::<Headers>();
    let status = upstream.status().as_u16();
    let headers = if is_view {
        view_headers(status, &service_headers)
    } else {
        api_response(&service_headers)
    };
    let body = if head_only || matches!(status, 204 | 304) {
        Body::Empty
    } else {
        Body::Upstream(upstream)
    };
    Response {
        status,
        headers,
        body,
        authenticated: true,
    }
}
