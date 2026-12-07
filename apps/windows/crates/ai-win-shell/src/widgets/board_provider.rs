mod abi;
mod factory;
mod host;
mod projection;
mod provider_abi;

pub use host::BoardHost;

use super::{
    pins_model::Face,
    presentation::valid_route_if_present,
    sync_controller::Data,
    widget_files::{find_snapshot, timeline_entry},
};
use crate::app::module_windows::ModuleWindows;
use ai_win_core::{
    bridge::generated::widgets::{
        WidgetCatalogAppAppId, WidgetFamily, WidgetInstance, WidgetInstanceKind,
    },
    localization::Locale,
};
use factory::{Event, Installed, Registration};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use windows::core::Result;

#[derive(Debug, Clone, Eq, PartialEq, Serialize, Deserialize)]
struct Selection {
    app: WidgetCatalogAppAppId,
    widget: ai_win_core::bridge::generated::widgets::WidgetDeclId,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
struct Published {
    selection: Option<Selection>,
    route: String,
}

struct Instance {
    current: Installed,
    selected: Option<Selection>,
    delivered: Option<(String, String, String)>,
    published: Option<Published>,
}

pub struct Board {
    manager: abi::Manager,
    slots: BTreeMap<String, Instance>,
    queue: Arc<Mutex<VecDeque<Event>>>,
    _registration: Registration,
    retry: Instant,
    survey_at: Instant,
    hydrated: bool,
}

impl Board {
    pub fn probe(wake: Arc<dyn Fn() + Send + Sync>) -> Result<Self> {
        // Factory activation proves that the actual WinRT Widgets contract is available.
        let manager = abi::Manager::activate()?;
        let queue = Arc::new(Mutex::new(VecDeque::new()));
        let registration = Registration::open(queue.clone(), wake)?;
        Ok(Self {
            manager,
            slots: BTreeMap::new(),
            queue,
            _registration: registration,
            retry: Instant::now(),
            survey_at: Instant::now(),
            hydrated: false,
        })
    }

    pub fn known(&self) -> bool {
        self.hydrated
    }

    pub fn recheck(&mut self) {
        self.survey_at = Instant::now();
    }

    fn survey(&mut self) {
        if self.survey_at > Instant::now() {
            return;
        }
        let result: Result<_> = self.manager.infos().or_else(|_| {
            // Broker restoration can invalidate the previous manager object.
            let manager = abi::Manager::activate()?;
            let infos = manager.infos()?;
            self.manager = manager;
            Ok(infos)
        });
        let Ok(infos) = result else {
            self.survey_at = Instant::now() + Duration::from_secs(5);
            return;
        };
        let mut present = std::collections::BTreeSet::new();
        for widget in infos.iter().flatten() {
            let Ok(context) = widget.context() else {
                return;
            };
            let Ok(current) = Installed::read(&context) else {
                continue;
            };
            present.insert(current.id.clone());
            let published = widget
                .state()
                .ok()
                .and_then(|state| read_state(&state.to_string_lossy()));
            self.see(current, published);
        }
        self.slots.retain(|id, _| present.contains(id));
        self.hydrated = true;
        self.survey_at = Instant::now() + Duration::from_secs(60);
    }

    pub fn tick(&mut self, data: Option<&Data>, windows: &ModuleWindows, locale: Locale) {
        self.survey();
        let events: Vec<_> = self
            .queue
            .lock()
            .expect("Widgets Board queue")
            .drain(..)
            .collect();
        for event in events {
            match event {
                Event::Seen(current) => {
                    self.see(current, None);
                    self.retry = Instant::now();
                }
                Event::Deleted(id) => {
                    self.slots.remove(&id);
                }
                Event::Inactive(id) => {
                    if let Some(widget) = self.slots.get_mut(&id) {
                        widget.current.active = false;
                    }
                }
                Event::Open(id, state) => {
                    if let Some(widget) = self.slots.get(&id)
                        && let Some(presented) = read_state(&state)
                        && widget.published.as_ref() == Some(&presented)
                    {
                        if let Some(selected) = presented.selection
                            && data.is_none_or(|data| data.app(&selected.app.0).is_some())
                        {
                            let _ = windows.open_widget_app(&selected.app.0, &presented.route);
                        } else {
                            let _ = windows.show(
                                ai_win_core::capabilities::surfaces::RendererSurface::Panel,
                                true,
                            );
                        }
                    }
                }
            }
        }
        if self.retry > Instant::now() {
            return;
        }
        for (id, widget) in &mut self.slots {
            if let Some(data) = data {
                widget.selected = choose(data, widget.current.family, widget.selected.take());
            } else if widget.published.is_some() {
                continue;
            }
            if !widget.current.active {
                continue;
            }
            let mut title = "Atd";
            let mut entry = None;
            if let Some(data) = data
                && let Some(selected) = &widget.selected
            {
                if let Some(app) = data.app(&selected.app.0) {
                    title = app["name"].as_str().unwrap_or("Atd");
                }
                if let Some(snapshot) = find_snapshot(
                    &data.sync,
                    &selected.app.0,
                    &selected.widget.0,
                    widget.current.family,
                ) {
                    entry = timeline_entry(snapshot);
                }
            }
            let route = valid_route_if_present(
                entry
                    .and_then(|entry| entry.route.as_ref())
                    .map(|route| route.0.as_str()),
            );
            let published = Published {
                selection: widget.selected.clone(),
                route: route.to_owned(),
            };
            let (template, data) = projection::card(
                title,
                entry.map(|entry| &entry.view),
                locale == Locale::SimplifiedChinese,
            );
            let state = serde_json::to_string(&published).unwrap_or_else(|_| "null".into());
            let material = (template, data, state);
            if widget.delivered.as_ref() != Some(&material) {
                if let Err(error) = self
                    .manager
                    .update(id, &material.0, &material.1, &material.2)
                {
                    eprintln!("Atd Widgets Board update: {error}");
                    self.retry = Instant::now() + Duration::from_secs(5);
                } else {
                    widget.delivered = Some(material);
                    widget.published = Some(published);
                }
            }
        }
    }

    pub fn instances(&self) -> impl Iterator<Item = WidgetInstance> + '_ {
        self.slots.values().filter_map(|slot| {
            let selected = slot.selected.as_ref()?;
            Some(WidgetInstance {
                kind: WidgetInstanceKind("AtdWidgetsBoard".into()),
                family: slot.current.family,
                app_id: Some(selected.app.clone()),
                widget_id: Some(selected.widget.clone()),
            })
        })
    }

    fn see(&mut self, current: Installed, published: Option<Published>) {
        if let Some(widget) = self.slots.get_mut(&current.id) {
            if widget.current.family != current.family {
                widget.delivered = None;
            }
            widget.current = current;
            if let Some(published) = published {
                widget.selected = published.selection.clone();
                widget.published = Some(published);
            }
        } else if self.slots.len() < 128 {
            self.slots.insert(
                current.id.clone(),
                Instance {
                    current,
                    selected: published.as_ref().and_then(|state| state.selection.clone()),
                    delivered: None,
                    published,
                },
            );
        }
    }
}

fn read_state(value: &str) -> Option<Published> {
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
    super::presentation::route(&previous.route).then_some(previous)
}

fn choose(data: &Data, family: WidgetFamily, previous: Option<Selection>) -> Option<Selection> {
    previous
        .filter(|selected| {
            pins_model::declared(
                data,
                &selected.app.0,
                &Face {
                    widget_id: selected.widget.clone(),
                    family,
                },
            )
        })
        .or_else(|| {
            data.sync.catalog.0.iter().find_map(|app| {
                let widget = app
                    .widgets
                    .0
                    .iter()
                    .find(|widget| widget.families.0.contains(&family))?;
                Some(Selection {
                    app: app.app_id.clone(),
                    widget: widget.id.clone(),
                })
            })
        })
}

use super::pins_model;
