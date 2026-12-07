use std::path::PathBuf;

use ai_win_core::relay::{
    headers::{Headers, request_is_marked},
    path::{NormalizedPath, RENDERER_ORIGIN, RawUrl, encode_segment},
};

use crate::view_scheme::ViewDocument;

#[cfg(windows)]
pub(crate) const MAX_RENDERER_BODY: usize = 64 * 1024 * 1024;
#[cfg(windows)]
pub(crate) const MAX_USER_APP_BODY: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct UserAppContent {
    id: String,
    origin: String,
    web_root: PathBuf,
    backend: String,
    entry: Option<String>,
}

impl UserAppContent {
    pub fn app(id: &str, web_root: PathBuf) -> Option<Self> {
        Self::new(id, web_root, format!("/v1/apps/{id}"))
    }

    pub fn plugin_surface(id: &str, surface: &str, web_root: PathBuf) -> Option<Self> {
        valid_surface(surface).then_some(())?;
        Self::new(id, web_root, format!("/v1/plugins/{id}/surfaces/{surface}"))
    }

    fn new(id: &str, web_root: PathBuf, backend: String) -> Option<Self> {
        valid_runtime_id(id).then_some(Self {
            id: id.to_owned(),
            origin: app_origin(id),
            web_root,
            backend,
            entry: None,
        })
    }

    pub fn with_entry(mut self, entry: &str) -> Option<Self> {
        if entry.is_empty() || entry.contains(['/', '\\', ':']) || entry == "." || entry == ".." {
            return None;
        }
        self.entry = Some(encode_segment(entry));
        Some(self)
    }

    pub(crate) fn entry_url(&self) -> String {
        format!("{}/{}", self.origin, self.entry.as_deref().unwrap_or(""))
    }

    pub fn app_id(&self) -> &str {
        &self.id
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    pub(crate) fn web_root(&self) -> &std::path::Path {
        &self.web_root
    }
}

pub(crate) fn app_origin(id: &str) -> String {
    format!("ai-userapp://{id}")
}

pub(crate) fn valid_runtime_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id.as_bytes().first().is_some_and(ascii_lower_or_digit)
        && id.as_bytes().last().is_some_and(ascii_lower_or_digit)
        && !id.contains("--")
        && !id.contains("..")
        && id
            .as_bytes()
            .iter()
            .all(|byte| ascii_lower_or_digit(byte) || b"-.".contains(byte))
}

fn ascii_lower_or_digit(byte: &u8) -> bool {
    byte.is_ascii_lowercase() || byte.is_ascii_digit()
}

pub(crate) fn valid_surface(name: &str) -> bool {
    (1..=128).contains(&name.len())
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
}

fn valid_app_api(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && (name.as_bytes()[0].is_ascii_alphabetic() || name.starts_with('_'))
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

#[derive(Debug)]
pub(crate) struct Request<'a> {
    pub uri: &'a str,
    pub method: &'a str,
    pub headers: &'a Headers,
    pub source: &'a str,
    /// Set from a successful main-frame NavigationStarting event before Source() is committed.
    pub entering_page: bool,
    pub document: bool,
}

#[derive(Debug)]
pub(crate) enum Target {
    RendererApi(NormalizedPath, Option<String>),
    View(ViewDocument),
    UserAppApi { path: String, query: Option<String> },
    Asset(AssetTarget),
}

#[derive(Debug)]
pub(crate) struct AssetTarget {
    pub path: NormalizedPath,
    pub raw_path: String,
    pub query: Option<String>,
}

impl AssetTarget {
    fn new(path: NormalizedPath, raw: RawUrl<'_>) -> Self {
        Self {
            path,
            raw_path: raw.path.to_owned(),
            query: raw.query.map(str::to_owned),
        }
    }
}

impl Request<'_> {
    pub fn renderer(&self) -> Result<Target, u16> {
        self.check_origin(RENDERER_ORIGIN)?;
        if self.uri.starts_with("ai-view:") {
            if !self.document
                || !read_method(self.method)
                || !trusted_source(self.source, RENDERER_ORIGIN)
            {
                return Err(403);
            }
            return ViewDocument::parse(self.uri).map(Target::View).ok_or(404);
        }
        let url = RawUrl::parse(self.uri, RENDERER_ORIGIN).map_err(|_| 403u16)?;
        let path = NormalizedPath::parse(url.path).map_err(|_| 403u16)?;
        if path.is_api() {
            self.check_api_initiator(RENDERER_ORIGIN)?;
            if !request_is_marked(self.method, self.headers) {
                return Err(403);
            }
            Ok(Target::RendererApi(path, url.query.map(str::to_owned)))
        } else if read_method(self.method) {
            Ok(Target::Asset(AssetTarget::new(path, url)))
        } else {
            Err(405)
        }
    }

    pub fn user_app(&self, app: &UserAppContent) -> Result<Target, u16> {
        self.check_origin(app.origin())?;
        let url = RawUrl::parse(self.uri, app.origin()).map_err(|_| 403u16)?;
        let path = NormalizedPath::parse(url.path).map_err(|_| 403u16)?;
        if path.segments().first().is_none_or(|first| first != "api") {
            return if read_method(self.method) {
                Ok(Target::Asset(AssetTarget::new(path, url)))
            } else {
                Err(405)
            };
        }
        self.check_api_initiator(app.origin())?;
        let [_, name] = path.segments() else {
            return Err(404);
        };
        if !valid_app_api(name) {
            return Err(404);
        }
        let path = match (name.as_str(), self.method) {
            ("events", "GET") => format!("{}/events", app.backend),
            ("events", _) => return Err(405),
            (_, "POST") if request_is_marked(self.method, self.headers) => {
                format!("{}/api/{}", app.backend, encode_segment(name))
            }
            (_, "POST") => return Err(403),
            _ => return Err(405),
        };
        Ok(Target::UserAppApi {
            path,
            query: url.query.map(str::to_owned),
        })
    }

    fn check_api_initiator(&self, expected: &str) -> Result<(), u16> {
        // WebView2 Source identifies the top-level page rather than the request initiator.
        // Origin is optional on browser reads, including media loads and EventSource.
        let origin = self.headers.get("origin");
        let site = self.headers.get("sec-fetch-site");
        if self.document
            || !trusted_source(self.source, expected)
            || origin.is_some_and(|origin| origin != expected)
            || site.is_some_and(|site| site != "same-origin")
            || (origin.is_none() && site.is_none())
        {
            return Err(403);
        }
        Ok(())
    }

    fn check_origin(&self, expected: &str) -> Result<(), u16> {
        if self
            .headers
            .get("origin")
            .is_some_and(|origin| origin != expected)
            || !(trusted_source(self.source, expected) || self.document && self.entering_page)
            || (!self.document
                && self
                    .headers
                    .get("sec-fetch-site")
                    .is_some_and(|site| site == "cross-site"))
        {
            return Err(403);
        }
        Ok(())
    }
}

pub(crate) fn trusted_source(source: &str, origin: &str) -> bool {
    RawUrl::parse(source, origin).is_ok()
}

pub(crate) fn read_method(method: &str) -> bool {
    matches!(method, "GET" | "HEAD")
}

#[cfg(test)]
mod tests;
