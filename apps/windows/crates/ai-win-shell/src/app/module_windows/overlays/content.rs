use super::*;
use ai_win_relay::RendererSource;
use std::{io::Read, path::PathBuf, sync::OnceLock};

#[derive(Serialize)]
pub(crate) struct ActivityGroup {
    pub title: String,
    pub rows: Vec<ActivityRow>,
}
#[derive(Serialize)]
pub(crate) struct ActivityRow {
    pub title: String,
    pub status: String,
    pub detail: String,
    pub index: usize,
}
#[derive(Serialize)]
pub(crate) struct ReviewSegment {
    pub kind: String,
    pub text: String,
}

pub(crate) enum Content {
    Review {
        source: Option<String>,
        changes: Vec<ReviewSegment>,
        note: Option<String>,
    },
    Compose {
        draft_actions: Vec<usize>,
    },
    Plain,
    Media(media::Preview, u16),
    Markdown,
    Activity(Vec<ActivityGroup>),
    MiniPanel {
        mode: edge::MiniMode,
        icons: Vec<edge::MiniIcon>,
    },
}

/// The same build emits the panel assets and these self-contained display-only scripts. The
/// host never accepts an asset path from a WebView or probes a network origin for overlay JS.
fn load_asset(
    slot: &'static OnceLock<Vec<u8>>,
    source: &RendererSource,
    relative: &str,
) -> Option<&'static [u8]> {
    if let Some(js) = slot.get() {
        return Some(js);
    }
    let root = match source {
        RendererSource::Bundle(root) => root.clone(),
        RendererSource::DevServer(_) if cfg!(debug_assertions) => {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../desktop/dist-native")
        }
        _ => return None,
    };
    let root = root.canonicalize().ok()?;
    let path = root.join(relative).canonicalize().ok()?;
    if !path.starts_with(&root) {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let info = file.metadata().ok()?;
    const MAX: u64 = 3 * 1024 * 1024;
    if !info.is_file() || info.len() > MAX {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX + 1).read_to_end(&mut bytes).ok()?;
    if bytes.is_empty() || bytes.len() as u64 > MAX {
        return None;
    }
    Some(slot.get_or_init(|| bytes))
}

pub(super) fn surface_asset(source: &RendererSource) -> Option<&'static [u8]> {
    static JS: OnceLock<Vec<u8>> = OnceLock::new();
    load_asset(&JS, source, "windows-surfaces/surface.js")
}

pub(super) fn markdown_asset(source: &RendererSource) -> Option<&'static [u8]> {
    static JS: OnceLock<Vec<u8>> = OnceLock::new();
    load_asset(&JS, source, "windows-surfaces/markdown.js")
}

#[derive(Default)]
pub(super) struct MarkdownStream {
    previous: String,
    identity: String,
}

impl MarkdownStream {
    pub fn post(&mut self, web: &ICoreWebView2, mut card: Value) -> windows::core::Result<()> {
        let text = card.get_mut("body").map(Value::take).unwrap_or_default();
        let text = text.as_str().unwrap_or_default();
        let identity = card["identity"].as_str().unwrap_or_default();
        let suffix = if identity == self.identity {
            text.strip_prefix(&self.previous)
        } else {
            None
        };
        let delta = suffix.unwrap_or(text);
        let generation = card["generation"].as_u64().unwrap_or_default();
        let id = identity.to_owned();
        card["append"] = json!(suffix.is_some());
        card["body"] = json!("");
        post(web, &card)?;
        let mut rest = delta;
        loop {
            let mut length = rest.len().min(32 * 1024);
            while !rest.is_char_boundary(length) {
                length -= 1;
            }
            let (chunk, tail) = rest.split_at(length);
            post(
                web,
                &json!({"kind":"chunk","chunk":chunk,"generation":generation,"end":tail.is_empty()}),
            )?;
            if tail.is_empty() {
                break;
            }
            rest = tail;
        }
        self.identity = id;
        self.previous = text.to_owned();
        Ok(())
    }
}

pub(super) fn post(web: &ICoreWebView2, value: &Value) -> windows::core::Result<()> {
    // SAFETY: This controller owns a fixed local document on this STA. Only serialized data
    // crosses the boundary, including all user-supplied Markdown and task request summaries.
    unsafe { web.PostWebMessageAsJson(&HSTRING::from(value.to_string())) }
}
