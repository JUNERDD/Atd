use super::{
    sync_controller::Data,
    widget_files::{WidgetFiles, read_json, write_json},
};
use ai_win_core::bridge::generated::widgets::{
    WidgetCatalogAppAppId, WidgetDeclId, WidgetFamily, WidgetInstance, WidgetInstanceKind,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use windows::Win32::Foundation::RECT;

const MAX_PINS: usize = 24;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Face {
    pub widget_id: WidgetDeclId,
    pub family: WidgetFamily,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Pin {
    pub app_id: WidgetCatalogAppAppId,
    pub widget: Option<Face>,
    pub frame: [i32; 4],
}

impl Pin {
    pub fn instance(&self) -> Option<WidgetInstance> {
        let face = self.widget.as_ref()?;
        Some(WidgetInstance {
            kind: WidgetInstanceKind("AtdDesktopPin".into()),
            family: face.family,
            app_id: Some(self.app_id.clone()),
            widget_id: Some(face.widget_id.clone()),
        })
    }

    pub fn bounds(&self) -> RECT {
        let [left, top, width, height] = self.frame;
        RECT {
            left,
            top,
            right: left.saturating_add(width),
            bottom: top.saturating_add(height),
        }
    }
}

pub struct Model {
    files: WidgetFiles,
    items: Vec<Pin>,
}

impl Model {
    pub fn new(files: WidgetFiles) -> Self {
        let mut items =
            read_json::<Vec<Pin>>(&files.root().join("pins.json"), 256 * 1024).unwrap_or_default();
        let mut seen = std::collections::BTreeSet::new();
        items.retain(|pin| {
            seen.insert(pin.app_id.0.clone())
                && (80..=4096).contains(&pin.frame[2])
                && (80..=4096).contains(&pin.frame[3])
        });
        items.truncate(MAX_PINS);
        Self { files, items }
    }

    pub fn items(&self) -> &[Pin] {
        &self.items
    }

    pub fn save(&mut self, items: Vec<Pin>) -> Result<(), String> {
        write_json(&self.files.root().join("pins.json"), &items)
            .map_err(|error| error.to_string())?;
        self.items = items;
        Ok(())
    }

    pub fn remove(&mut self, id: &str) -> Result<(), String> {
        let list: Vec<_> = self
            .items
            .iter()
            .filter(|pin| pin.app_id.0 != id)
            .cloned()
            .collect();
        if list.len() == self.items.len() {
            return Ok(());
        }
        self.save(list)
    }

    pub fn put(&mut self, pin: Pin) -> Result<(), String> {
        let mut next = self.items.clone();
        if let Some(current) = next.iter_mut().find(|row| row.app_id == pin.app_id) {
            *current = pin;
        } else if next.len() < MAX_PINS {
            next.push(pin);
        } else {
            return Err("Atd can keep up to 24 desktop pins.".into());
        }
        self.save(next)
    }

    pub fn reconcile(&mut self, data: &Data) -> Result<(), String> {
        let mut pins: Vec<_> = self
            .items
            .iter()
            .filter(|pin| data.app(&pin.app_id.0).is_some())
            .cloned()
            .collect();
        for pin in &mut pins {
            if pin
                .widget
                .as_ref()
                .is_some_and(|face| !declared(data, &pin.app_id.0, face))
            {
                pin.widget = None;
            }
        }
        if pins != self.items {
            self.save(pins)?;
        }
        Ok(())
    }

    pub fn state(&self) -> Value {
        let pins: Vec<_> = self
            .items
            .iter()
            .map(|pin| {
                json!({
                    "appId":pin.app_id, "widgetId":pin.widget.as_ref().map(|face| &face.widget_id),
                    "family":pin.widget.as_ref().map(|face| face.family),
                })
            })
            .collect();
        json!({"pins":pins})
    }
}

pub fn declared(data: &Data, app: &str, face: &Face) -> bool {
    catalog(data, app).is_some_and(|value| {
        value
            .widgets
            .0
            .iter()
            .any(|widget| widget.id == face.widget_id && widget.families.0.contains(&face.family))
    })
}

pub fn catalog<'a>(
    data: &'a Data,
    app: &str,
) -> Option<&'a ai_win_core::bridge::generated::widgets::WidgetCatalogApp> {
    data.sync.catalog.0.iter().find(|item| item.app_id.0 == app)
}

pub fn default_face(data: &Data, app: &str) -> Option<Face> {
    let widget = catalog(data, app)?.widgets.0.first()?;
    let family = [
        WidgetFamily::SystemSmall,
        WidgetFamily::SystemMedium,
        WidgetFamily::SystemLarge,
    ]
    .into_iter()
    .find(|family| widget.families.0.contains(family))?;
    Some(Face {
        widget_id: widget.id.clone(),
        family,
    })
}

pub fn size(face: Option<&Face>) -> (i32, i32) {
    match face.map(|face| face.family) {
        None | Some(WidgetFamily::SystemSmall) => (170, 170),
        Some(WidgetFamily::SystemMedium) => (364, 170),
        Some(WidgetFamily::SystemLarge) => (364, 382),
    }
}

pub fn family_for_frame(
    data: &Data,
    pin: &Pin,
    logical_width: f64,
    logical_height: f64,
) -> Option<WidgetFamily> {
    let face = pin.widget.as_ref()?;
    let declared = catalog(data, &pin.app_id.0)?
        .widgets
        .0
        .iter()
        .find(|widget| widget.id == face.widget_id)?;
    declared.families.0.iter().copied().min_by(|left, right| {
        let score = |family| {
            let (width, height) = size(Some(&Face {
                widget_id: face.widget_id.clone(),
                family,
            }));
            (logical_width - f64::from(width)).hypot(logical_height - f64::from(height))
        };
        score(*left).total_cmp(&score(*right))
    })
}
