use ai_win_core::bridge::generated::widgets::{WidgetCatalogAppAppId, WidgetDeclId};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Selection {
    pub(super) app: WidgetCatalogAppAppId,
    pub(super) widget: WidgetDeclId,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Published {
    pub(super) selection: Option<Selection>,
    pub(super) route: String,
}

pub(super) fn read_state(value: &str) -> Option<Published> {
    if value.len() > 2048 {
        return None;
    }
    let previous = serde_json::from_str::<Published>(value).ok().or_else(|| {
        serde_json::from_str::<Selection>(value)
            .ok()
            .map(|selection| Published {
                selection: Some(selection),
                route: "/".into(),
            })
    })?;
    if let Some(selected) = &previous.selection {
        WidgetCatalogAppAppId::try_from(selected.app.0.clone()).ok()?;
        WidgetDeclId::try_from(selected.widget.0.clone()).ok()?;
    }
    super::super::presentation::route(&previous.route).then_some(previous)
}

pub(super) fn surveyed_state(value: &str) -> Option<Published> {
    let published = read_state(value);
    if !value.is_empty() && published.is_none() {
        eprintln!("Atd Widgets Board ignored an invalid persisted widget state.");
    }
    published
}
