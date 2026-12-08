use super::{
    app_loop::App,
    app_runtime::{Revision, Runtime, runtime},
    renderer::Session,
    surface_calls::{self, Requester},
};
use crate::{
    capabilities::client::Service,
    win32::{Surface, Window},
};
use ai_win_relay::{RelayState, Responder, user_app_theme_payload};
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::{Rc, Weak},
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};
use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetForegroundWindow};

#[derive(Debug)]
enum Job {
    Open { surface: Surface, serial: u64 },
    Diagnostic { id: String, event: Value },
}

type OpenResult = (Surface, u64, Result<Runtime, String>);
const OPEN_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub(super) struct OpenAttempt {
    pub serial: u64,
    pub requester: Requester,
    pub deadline: Instant,
    pub destination: Option<(Weak<Window>, Revision)>,
    pub failure: Option<String>,
    pub pin_route: Option<String>,
}

struct PendingOpen {
    attempt: OpenAttempt,
    reply: Option<Responder>,
}

pub struct UserApps {
    jobs: mpsc::SyncSender<Job>,
    results: mpsc::Receiver<OpenResult>,
    serial: Cell<u64>,
    pending: RefCell<HashMap<Surface, PendingOpen>>,
    revisions: RefCell<HashMap<Surface, Revision>>,
    theme: RefCell<Value>,
    diagnostics_rate: RefCell<HashMap<String, (Instant, u32)>>,
}

impl UserApps {
    pub fn new(relay: Arc<RelayState>, wake: Arc<dyn Fn() + Send + Sync>) -> Result<Self, String> {
        let service = Service::new(relay)?;
        let (jobs, queue) = mpsc::sync_channel(16);
        let (tx, results) = mpsc::channel();
        std::thread::Builder::new()
            .name("atd-app-runtime".into())
            .spawn(move || {
                for request in queue {
                    match request {
                        Job::Open { surface, serial } => {
                            let result = runtime(&service, &surface);
                            if tx.send((surface, serial, result)).is_err() {
                                break;
                            }
                            wake();
                        }
                        Job::Diagnostic { id, event } => {
                            let Ok(endpoint) = service.endpoint() else {
                                continue;
                            };
                            let _ = service.request(
                                &endpoint,
                                Method::POST,
                                &format!("/v1/apps/{id}/diagnostics"),
                                Some(&event),
                            );
                        }
                    }
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            jobs,
            results,
            serial: Cell::new(0),
            pending: RefCell::default(),
            revisions: RefCell::default(),
            theme: RefCell::default(),
            diagnostics_rate: RefCell::default(),
        })
    }

    pub fn open(&self, window: &Rc<Window>, surface: Surface, reply: Responder) {
        self.enqueue_open(window, surface, Some(reply), None);
    }

    pub(in crate::app) fn open_from_pin(&self, panel: &Rc<Window>, app: &str, route: &str) {
        self.enqueue_open(
            panel,
            Surface::UserApp(app.into()),
            None,
            Some(route.into()),
        );
    }

    fn enqueue_open(
        &self,
        window: &Rc<Window>,
        surface: Surface,
        reply: Option<Responder>,
        pin_route: Option<String>,
    ) {
        let problem = if self.pending.borrow().contains_key(&surface) {
            "This window is already opening. Try again shortly."
        } else {
            let serial = self.serial.get().wrapping_add(1);
            self.serial.set(serial);
            if self
                .jobs
                .try_send(Job::Open {
                    surface: surface.clone(),
                    serial,
                })
                .is_ok()
            {
                let attempt = OpenAttempt {
                    serial,
                    requester: Requester::new(window),
                    deadline: Instant::now() + OPEN_TIMEOUT,
                    destination: None,
                    failure: None,
                    pin_route,
                };
                self.pending
                    .borrow_mut()
                    .insert(surface, PendingOpen { attempt, reply });
                return;
            }
            "The Windows shell is busy. Try again shortly."
        };
        if let Some(reply) = reply {
            reply.error(problem);
        }
    }

    pub fn drain(&self, app: &Rc<App>) {
        let attempts = self
            .pending
            .borrow()
            .iter()
            .map(|(surface, open)| (surface.clone(), open.attempt.clone()))
            .collect::<Vec<_>>();
        for (surface, attempt) in attempts {
            surface_calls::advance_open(app, &surface, attempt);
        }
        while let Ok((surface, serial, result)) = self.results.try_recv() {
            if self.attempt(&surface, serial).is_none() {
                continue;
            }
            match result {
                Ok(runtime) => surface_calls::show_runtime(app, surface, runtime, serial),
                Err(error) => self.finish(&surface, serial, Err(error)),
            }
        }
    }

    pub(super) fn attempt(&self, surface: &Surface, serial: u64) -> Option<OpenAttempt> {
        self.pending
            .borrow()
            .get(surface)
            .filter(|open| open.attempt.serial == serial)
            .map(|open| open.attempt.clone())
    }

    pub(super) fn bind(
        &self,
        surface: &Surface,
        serial: u64,
        window: &Rc<Window>,
        revision: Revision,
        replaced: Option<HWND>,
    ) {
        if let Some(open) = self.pending.borrow_mut().get_mut(surface)
            && open.attempt.serial == serial
        {
            open.attempt.requester.note_replaced(replaced);
            open.attempt.destination = Some((Rc::downgrade(window), revision));
        }
    }

    pub(super) fn fail(&self, surface: &Surface, serial: u64, error: String) {
        if let Some(open) = self.pending.borrow_mut().get_mut(surface)
            && open.attempt.serial == serial
        {
            open.attempt.failure.get_or_insert(error);
        }
    }

    pub(super) fn finish(&self, surface: &Surface, serial: u64, result: Result<(), String>) {
        use std::collections::hash_map::Entry;
        let mut pending = self.pending.borrow_mut();
        if let Entry::Occupied(entry) = pending.entry(surface.clone())
            && entry.get().attempt.serial == serial
        {
            let reply = entry.remove().reply;
            drop(pending);
            if let Some(reply) = reply {
                surface_calls::reply_open(reply, result);
            } else if let Err(error) = result {
                eprintln!("Atd desktop pin could not open its app: {error}");
            }
        }
    }

    pub fn close(&self, app: &App, surface: &Surface) {
        if let Some(pending) = self.pending.borrow_mut().remove(surface)
            && let Some(reply) = pending.reply
        {
            reply.error("The window was closed before it opened.");
        }
        self.closed_revision(app, surface);
    }

    pub(super) fn closed_revision(&self, app: &App, surface: &Surface) {
        if self.revisions.borrow_mut().remove(surface).is_some() {
            self.publish(app, surface, None, None);
        }
    }

    pub fn revision(&self, surface: &Surface) -> Option<Revision> {
        self.revisions.borrow().get(surface).cloned()
    }

    pub fn opened(&self, app: &App, surface: Surface, revision: Revision) {
        self.revisions
            .borrow_mut()
            .insert(surface.clone(), revision.clone());
        self.publish(app, &surface, Some(&revision), None);
    }

    pub fn replay(&self, app: &App, target: &Surface) {
        for (surface, revision) in self.revisions.borrow().iter() {
            self.publish(app, surface, Some(revision), Some(target));
        }
    }

    fn publish(
        &self,
        app: &App,
        surface: &Surface,
        revision: Option<&Revision>,
        target: Option<&Surface>,
    ) {
        let open = revision.is_some();
        let (event, value) = match surface {
            Surface::UserApp(id) => {
                let version = match revision {
                    Some(Revision::App(version)) => Some(*version),
                    _ => None,
                };
                (
                    "userApp.state",
                    json!({ "appId": id, "open": open, "version": version }),
                )
            }
            Surface::Plugin { id, name } => (
                "pluginSurface.state",
                json!({ "pluginId": id, "surface": name, "open": open }),
            ),
            _ => return,
        };
        if let Some(target) = target {
            app.send(target, event, value, false);
        } else {
            app.broadcast(event, value, false);
        }
    }

    pub fn set_theme(&self, app: &App, theme: Value) {
        self.theme.replace(theme);
        self.refresh_theme(app);
    }

    pub fn refresh_theme(&self, app: &App) {
        for window in app.windows.all() {
            self.send_theme(app, &window.surface);
        }
    }

    pub fn send_theme(&self, app: &App, surface: &Surface) {
        let session = app.sessions.borrow().get(surface).cloned();
        if let Some(Session::UserApp(session)) = session {
            let dark = app
                .override_dark
                .get()
                .unwrap_or(app.appearance.borrow().dark);
            let plugin_surface = matches!(surface, Surface::Plugin { .. });
            session.theme(user_app_theme_payload(
                app.language.get().renderer_language(),
                dark,
                plugin_surface,
                &self.theme.borrow(),
            ));
        }
    }

    pub fn update_window_state(&self, app: &App, surface: &Surface) {
        let session = app.sessions.borrow().get(surface).cloned();
        if let Some(Session::UserApp(session)) = session
            && let Some(window) = app.windows.get(surface)
        {
            // SAFETY: Foreground status is a synchronous desktop query with no borrowed storage.
            let active = unsafe { GetForegroundWindow() == window.hwnd.get() };
            session.window_state(json!({
                "active": active,
                "reduceTransparency": app.appearance.borrow().reduce_transparency,
            }));
        }
    }

    pub(super) fn submit_diagnostic(&self, surface: &Surface, entry: Value) {
        let Surface::UserApp(id) = surface else {
            return;
        };
        let mut limits = self.diagnostics_rate.borrow_mut();
        let now = Instant::now();
        limits.retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(60));
        let (_, accepted) = limits.entry(id.clone()).or_insert((now, 0));
        if *accepted >= 60 {
            return;
        }
        *accepted += 1;
        let _ = self.jobs.try_send(Job::Diagnostic {
            id: id.clone(),
            event: json!({"entries":[entry]}),
        });
    }
}
