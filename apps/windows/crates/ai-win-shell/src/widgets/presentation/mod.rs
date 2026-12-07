mod format;
mod symbols;
mod tree;

use super::{
    pins_model::{Face, catalog},
    sync_controller::{Data, image_mime},
    widget_files::{find_snapshot, read_bytes, timeline_entry},
};
use ai_win_core::{
    bridge::generated::widgets::{IMAGE_MAX_BYTES, WidgetCatalogAppAppId, WidgetEntry},
    localization::Locale,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::fmt::Write;

pub use format::{ACTION, route};
use format::{escape, link};
const STYLE: &str = include_str!("widget.css");
const IMAGE_BUDGET: usize = 1150 * 1024;

pub fn html(data: &Data, app: &str, face: Option<&Face>, locale: Locale) -> String {
    let info = data.app(app).unwrap_or(&Value::Null);
    let name = info["name"].as_str().unwrap_or("Atd");
    let accent = catalog(data, app)
        .and_then(|app| app.accent_color.as_ref().map(|color| color.0.as_str()))
        .or_else(|| info["accentColor"].as_str())
        .filter(|accent| {
            accent.len() == 7
                && accent.starts_with('#')
                && accent[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
        })
        .unwrap_or("#0078d4");
    let current = face
        .and_then(|face| find_snapshot(&data.sync, app, &face.widget_id.0, face.family))
        .and_then(timeline_entry);
    let route = current
        .and_then(|entry| entry.route.as_ref())
        .map_or("/", |route| route.0.as_str());
    let lang = locale.renderer_language();
    let mut result = format!(
        r#"<!DOCTYPE html><html lang="{lang}"><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'">
        <style>{STYLE}</style><body><main style="--accent:{accent}" aria-label="{}">
        <a class="card-link" aria-label="{}" href="{}"></a>"#,
        escape(name),
        escape(name),
        link(route),
    );
    match (face, current) {
        (None, _) => tile(&mut result, data, app, name, info["description"].as_str()),
        (Some(_), Some(entry)) => {
            if append_tree(&mut result, data, app, entry).is_err() {
                let fallback = locale
                    .text("pin.unreadable")
                    .unwrap_or("This widget can’t be shown.");
                let _ = write!(result, "<p>{}</p>", escape(fallback));
            }
        }
        (Some(face), None) => {
            let title = catalog(data, app)
                .and_then(|app| app.widgets.0.iter().find(|decl| decl.id == face.widget_id))
                .map_or("", |widget| widget.title.0.as_str());
            let _ = write!(
                result,
                "<div class='stand-in'><span class='glyph'>▦</span><strong>{}</strong><small>{}</small></div>",
                escape(name),
                escape(title)
            );
        }
    }
    result.push_str("</main></body></html>");
    result
}

fn tile(result: &mut String, data: &Data, app: &str, name: &str, description: Option<&str>) {
    let id = WidgetCatalogAppAppId(app.into());
    let icon = read_bytes(&data.dir.icon(&id), IMAGE_MAX_BYTES as u64).ok();
    let _ = write!(result, "<div class='tile'>");
    if let Some(icon) = icon {
        let _ = write!(
            result,
            "<img class='tile-icon' src='data:image/svg+xml;base64,{}' alt=''>",
            STANDARD.encode(icon)
        );
    } else {
        result.push_str("<span class='tile-icon glyph' aria-hidden='true'>▦</span>");
    }
    let description = description.unwrap_or_default();
    let _ = write!(
        result,
        "<div class='tile-info'><strong>{}</strong><small>{}</small></div></div>",
        escape(name),
        escape(description)
    );
}

fn append_tree(
    result: &mut String,
    data: &Data,
    app: &str,
    entry: &WidgetEntry,
) -> Result<(), serde_json::Error> {
    let node = serde_json::to_value(&entry.view)?;
    let mut budget = IMAGE_BUDGET;
    tree::render(
        result,
        &node,
        &mut |source| {
            let bytes = read_bytes(
                &data.dir.image(app, source),
                (IMAGE_MAX_BYTES.min(budget)) as u64,
            )
            .ok()?;
            let mime = image_mime(&bytes)?;
            budget = budget.saturating_sub(bytes.len());
            Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
        },
        0,
    );
    Ok(())
}

#[cfg(feature = "win11-widgets-board")]
pub fn valid_route_if_present(value: Option<&str>) -> &str {
    value.filter(|value| route(value)).unwrap_or("/")
}
