use crate::{
    capabilities::client::{Service, decode},
    win32::{Surface, dpi_geometry::Size, windows::Presentation},
};
use ai_win_relay::UserAppContent;
use reqwest::Method;
use serde_json::Value;
use std::path::PathBuf;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Revision {
    App(u64),
    Plugin(String),
}

#[derive(Debug)]
pub struct Runtime {
    pub title: String,
    pub size: Size,
    pub minimum: Size,
    pub revision: Revision,
    pub content: UserAppContent,
    pub presentation: Presentation,
}

pub fn runtime(service: &Service, surface: &Surface) -> Result<Runtime, String> {
    let route = match surface {
        Surface::UserApp(id) => format!("/v1/apps/{id}/runtime"),
        Surface::Plugin { id, name } => format!("/v1/plugins/{id}/surfaces/{name}/host"),
        _ => return Err("Unknown user app window.".into()),
    };
    let endpoint = service.endpoint()?;
    let response = decode(service.request(&endpoint, Method::GET, &route, None)?)?;
    let root = PathBuf::from(text(&response, "webRoot")?);
    if !root.is_absolute() || !root.is_dir() {
        return Err("The installed user app content is unavailable.".into());
    }
    let (title, revision, content, entry) = match surface {
        Surface::UserApp(id) if response["appId"] == *id => (
            text(&response, "name")?,
            Revision::App(
                response["version"]
                    .as_u64()
                    .filter(|version| *version > 0)
                    .ok_or("Invalid app version.")?,
            ),
            UserAppContent::app(id, root),
            "index.html",
        ),
        Surface::Plugin { id, name }
            if response["runtimeId"] == *id && response["surface"] == *name =>
        {
            (
                text(&response, "title")?,
                Revision::Plugin(text(&response, "revision")?.to_owned()),
                UserAppContent::plugin_surface(id, name, root),
                text(&response, "entry")?,
            )
        }
        _ => return Err("The service returned the wrong user app.".into()),
    };
    if entry.is_empty()
        || entry == "."
        || entry == ".."
        || entry
            .chars()
            .any(|ch| ch.is_control() || "/\\%?#:".contains(ch))
    {
        return Err("Invalid user app entry document.".into());
    }
    let window = &response["window"];
    let presentation = match surface {
        Surface::UserApp(_) if response["surface"] == "glass" => Presentation::Glass,
        Surface::UserApp(_) => Presentation::Opaque,
        Surface::Plugin { .. } => {
            match (response["type"].as_str(), response["material"].as_str()) {
                (Some("panel"), Some("glass")) => Presentation::FloatingGlass,
                (Some("panel"), Some("opaque")) => Presentation::FloatingOpaque,
                (Some("window"), Some("glass")) => Presentation::Glass,
                (Some("window"), Some("opaque")) => Presentation::Opaque,
                _ => return Err("Invalid plugin surface presentation.".into()),
            }
        }
        _ => return Err("Unknown user app window.".into()),
    };
    Ok(Runtime {
        presentation,
        title: title.to_owned(),
        size: Size::new(dimension(window, "width")?, dimension(window, "height")?),
        minimum: Size::new(
            dimension(window, "minWidth")?,
            dimension(window, "minHeight")?,
        ),
        revision,
        content: content
            .and_then(|content| content.with_entry(entry))
            .ok_or("Invalid app identity or entry document.")?,
    })
}

fn text<'a>(value: &'a Value, name: &str) -> Result<&'a str, String> {
    value[name]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("Missing {name} in app runtime."))
}

fn dimension(value: &Value, name: &str) -> Result<f64, String> {
    value[name]
        .as_f64()
        .filter(|number| (1.0..=4096.0).contains(number))
        .ok_or_else(|| format!("Invalid app window {name}."))
}
