use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use ai_win_core::relay::{
    csp,
    dev_rules::{self, LoopbackOrigin},
    headers::Headers,
};

use crate::{
    endpoint::RelayState,
    request_gate::AssetTarget,
    response::{Body, Response},
};

#[derive(Debug, Clone)]
pub enum RendererSource {
    Bundle(PathBuf),
    DevServer(LoopbackOrigin),
}

impl RendererSource {
    pub(crate) async fn asset(
        &self,
        relay: &RelayState,
        target: AssetTarget,
        method: &str,
        page: &Headers,
    ) -> Response {
        match self {
            Self::Bundle(root) => {
                local_asset(root, &target, method, &csp::renderer(None), true).await
            }
            Self::DevServer(origin) => proxy_asset(relay, origin, &target, method, page).await,
        }
    }
}

pub(crate) async fn user_asset(root: &Path, target: &AssetTarget, method: &str) -> Response {
    local_asset(root, target, method, csp::USER_APP, false).await
}

async fn local_asset(
    root: &Path,
    asset: &AssetTarget,
    method: &str,
    html_csp: &str,
    immutable_assets: bool,
) -> Response {
    let selected = async {
        let root = tokio::fs::canonicalize(root).await.ok()?;
        let file = resolve(&root, asset).await?;
        let opened = tokio::fs::File::open(&file).await.ok()?;
        let info = opened.metadata().await.ok()?.is_file().then_some(opened)?;
        Some((file, info))
    }
    .await;

    let Some((file, opened)) = selected else {
        return Response::error(404);
    };
    let kind = content_type(&file);
    let immutable = immutable_assets && asset.raw_path.starts_with("/assets/") && !is_html(kind);
    let mut headers = asset_headers(kind, html_csp, immutable);
    if let Ok(info) = opened.metadata().await {
        headers.insert("content-length".into(), info.len().to_string());
    }
    let body = if method == "HEAD" {
        Body::Empty
    } else {
        Body::File(opened)
    };
    Response {
        status: 200,
        headers,
        body,
        authenticated: false,
    }
}

async fn resolve(root: &Path, asset: &AssetTarget) -> Option<PathBuf> {
    let mut candidate = root.to_owned();
    if asset.path.segments().is_empty() {
        candidate.push("index.html");
    } else {
        for segment in asset.path.segments() {
            if !windows_file_segment(segment) {
                return None;
            }
            candidate.push(segment);
        }
    }
    let file = tokio::fs::canonicalize(candidate).await.ok()?;
    file.starts_with(root).then_some(file)
}

fn windows_file_segment(segment: &str) -> bool {
    if segment.ends_with(['.', ' ']) || segment.bytes().any(|byte| b"<>:\"|?*".contains(&byte)) {
        return false;
    }
    let stem = segment
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|number| {
            matches!(
                number,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

async fn proxy_asset(
    relay: &RelayState,
    origin: &LoopbackOrigin,
    asset: &AssetTarget,
    method: &str,
    page: &Headers,
) -> Response {
    if !dev_rules::allows(&asset.path, asset.query.as_deref()) {
        return Response::error(403);
    }
    // Vite distinguishes a literal @fs prefix from an escaped one.
    let url = crate::api_relay::target_url(origin.http(), &asset.raw_path, asset.query.as_deref());
    let method = if method == "HEAD" {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let mut request = relay
        .client
        .request(method, url)
        .timeout(Duration::from_secs(20));
    if let Some(accept) = page.get("accept") {
        request = request.header("accept", accept);
    }
    let Ok(upstream) = request.send().await else {
        return Response::error(502);
    };
    let status = upstream.status().as_u16();
    if !(200..=299).contains(&status) {
        return Response::error(status);
    }
    let kind = upstream
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_else(|| content_type(Path::new(&asset.raw_path)));
    let immutable = !is_html(kind)
        && upstream
            .headers()
            .get("cache-control")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.contains("immutable"));
    let headers = asset_headers(kind, &csp::renderer(Some(origin)), immutable);
    Response {
        status,
        headers,
        body: Body::Upstream(upstream),
        authenticated: false,
    }
}

fn asset_headers(kind: &str, html_csp: &str, immutable: bool) -> Headers {
    let cache = if immutable {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let mut headers = Headers::from([
        ("content-type".into(), kind.into()),
        ("x-content-type-options".into(), "nosniff".into()),
        ("cache-control".into(), cache.into()),
    ]);
    headers.insert("content-security-policy".into(), html_csp.into());
    headers
}

fn is_html(kind: &str) -> bool {
    kind.split(';').next() == Some("text/html")
}

fn content_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("mjs" | "js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("txt") => "text/plain",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("avif") => "image/avif",
        Some("jpeg" | "jpg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("ico") => "image/x-icon",
        Some("webp") => "image/webp",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("wasm") => "application/wasm",
        Some("mp4") => "video/mp4",
        Some("mp3") => "audio/mpeg",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn static_files_cannot_select_windows_special_paths() {
        for invalid in [
            "C:",
            "image:alternate-stream",
            "aux.png",
            "COM¹.txt",
            "LPT1",
            "logo.",
            "file ",
        ] {
            assert!(!windows_file_segment(invalid), "{invalid}");
        }
        assert!(windows_file_segment("com.zen.png"));
    }
}
