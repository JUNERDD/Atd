mod abi;
mod factory;
mod host;
mod projection;
mod provider_abi;
mod recovery;

pub use host::BoardHost;

use super::{
    pins_model::{self, Face},
    presentation::valid_route_if_present,
    sync_controller::Data,
    widget_files::{find_snapshot, timeline_entry},
};
use crate::app::module_windows::ModuleWindows;
use ai_win_core::{
    bridge::generated::widgets::{
        WidgetCatalogAppAppId, WidgetDeclId, WidgetFamily, WidgetInstance, WidgetInstanceKind,
    },
    localization::Locale,
};
use factory::{Event, Installed, Registration};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use windows::core::Result;

#[derive(Debug, Clone, Eq, PartialEq, Serialize, Deserialize)]
struct Selection {
    app: WidgetCatalogAppAppId,
    widget: WidgetDeclId,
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
    confirmed: bool,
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
            confirmed: false,
        })
    }

    pub fn known(&self) -> bool {
        self.confirmed
    }

    pub fn recheck(&mut self) {
        self.survey_at = Instant::now();
    }

    fn survey(&mut self) {
        if self.survey_at > Instant::now() {
            return;
        }
        if let Err(error) = self.survey_complete() {
            self.confirmed = false;
            self.survey_at = Instant::now() + recovery::RETRY;
            eprintln!("Atd Widgets Board survey: {error}");
        }
    }

    fn survey_complete(&mut self) -> Result<()> {
        use windows::Win32::Foundation::{E_INVALIDARG, E_POINTER};
        let infos = self.manager.infos().or_else(|_| {
            // Broker restoration can invalidate the previous manager object.
            let manager = abi::Manager::activate()?;
            let infos = manager.infos()?;
            self.manager = manager;
            Ok::<_, windows::core::Error>(infos)
        })?;
        let observed = recovery::snapshot(
            infos.iter().map(|widget| {
                let widget = widget.as_ref().ok_or(E_POINTER)?;
                let current = Installed::read(&widget.context()?)?;
                let state = widget.state()?.to_string_lossy();
                let published = read_state(&state);
                if !state.is_empty() && published.is_none() {
                    return Err(E_INVALIDARG.into());
                }
                Ok((current.id.clone(), (current, published)))
            }),
            || windows::core::Error::from(E_INVALIDARG),
        )?;
        self.slots.retain(|id, _| observed.contains_key(id));
        for (current, published) in observed.into_values() {
            self.see(current, Some(published));
        }
        self.confirmed = true;
        self.survey_at = Instant::now() + Duration::from_secs(60);
        Ok(())
    }

    fn actions(&mut self) -> Vec<Published> {
        let queue = self.queue.clone();
        let mut queue = queue.lock().expect("Widgets Board queue");
        let mut opens = VecDeque::new();
        let mut deleted = BTreeSet::new();
        for event in queue.drain(..) {
            match event {
                Event::Seen(current) => {
                    deleted.remove(&current.id);
                    self.see(current, None);
                    self.retry = Instant::now();
                }
                Event::Deleted(id) => {
                    self.slots.remove(&id);
                    deleted.insert(id);
                }
                Event::Inactive(id) => {
                    if let Some(widget) = self.slots.get_mut(&id) {
                        widget.current.active = false;
                    }
                }
                Event::Open { .. } => opens.push_back(event),
            }
        }
        let mut ready = Vec::new();
        for event in opens {
            let Event::Open {
                ref id,
                ref state,
                expires,
            } = event
            else {
                unreachable!()
            };
            let Some(presented) = read_state(state) else {
                eprintln!("Atd Widgets Board discarded an invalid action state.");
                continue;
            };
            let published = self
                .slots
                .get(id)
                .and_then(|widget| widget.published.as_ref());
            match recovery::action(
                self.confirmed,
                deleted.contains(id),
                published,
                &presented,
                Instant::now(),
                expires,
            ) {
                recovery::Action::Wait => queue.push_back(event),
                recovery::Action::Open => ready.push(presented),
                recovery::Action::Reject => {
                    eprintln!("Atd Widgets Board discarded an expired or unmatched action.")
                }
            }
        }
        ready
    }

    pub fn tick(&mut self, data: Option<&Data>, windows: &ModuleWindows, locale: Locale) {
        self.survey();
        for presented in self.actions() {
            if let Some(selected) = presented.selection
                && data.is_none_or(|data| data.app(&selected.app.0).is_some())
                && windows
                    .open_widget_app(&selected.app.0, &presented.route)
                    .is_ok()
            {
                continue;
            }
            let _ = windows.show(
                ai_win_core::capabilities::surfaces::RendererSurface::Panel,
                true,
            );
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
            let selected = slot.published.as_ref()?.selection.as_ref()?;
            Some(WidgetInstance {
                kind: WidgetInstanceKind("AtdWidgetsBoard".into()),
                family: slot.current.family,
                app_id: Some(selected.app.clone()),
                widget_id: Some(selected.widget.clone()),
            })
        })
    }

    fn see(&mut self, current: Installed, survey: Option<Option<Published>>) {
        if let Some(widget) = self.slots.get_mut(&current.id) {
            if widget.current.family != current.family {
                widget.delivered = None;
            }
            widget.current = current;
            if let Some(published) = survey {
                if widget.published != published {
                    widget.delivered = None;
                }
                widget.selected = published.as_ref().and_then(|state| state.selection.clone());
                widget.published = published;
            }
        } else if self.slots.len() < 128 {
            let published = survey.flatten();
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
    if let Some(selected) = &previous.selection {
        WidgetCatalogAppAppId::try_from(selected.app.0.clone()).ok()?;
        WidgetDeclId::try_from(selected.widget.0.clone()).ok()?;
    }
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
