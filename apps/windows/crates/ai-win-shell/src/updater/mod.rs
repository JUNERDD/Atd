use atd_install::{canonical, member, package, policy};
mod delta;
mod download;
mod guard_policy;
mod handoff;
mod maintenance;
pub mod maintenance_cli;
mod managed_probe;
mod notes;
mod observing;
mod prepared;
mod quit_guard;
mod velopack_client;
mod verify_cli;
pub use verify_cli::verify_command;

use crate::{
    app::{app_loop::App, platform::show_error},
    capabilities::client::Service,
    win32::{Surface, Window},
};
use ai_win_core::localization::Locale;
use download::Download;
use policy::Asset;
use prepared::Prepared;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, Sender, channel},
    },
};
use velopack_client::{Client, Phase};
use windows::{
    Win32::{Foundation::HWND, UI::WindowsAndMessaging::*},
    core::{HSTRING, w},
};

enum ResultEvent {
    Phase(Phase),
    Checked(Result<Option<Asset>, String>, bool),
    Prepared(Result<Prepared, String>, bool),
}

pub struct Updater {
    client: Option<Client>,
    service: Service,
    maintenance: Option<maintenance::Pending>,
    guard: quit_guard::Guard,
    tx: Sender<ResultEvent>,
    rx: Receiver<ResultEvent>,
    busy: Cell<bool>,
    cancelled: RefCell<Arc<AtomicBool>>,
    ready: RefCell<Option<Asset>>,
    pub notes: notes::Reminder,
    state: RefCell<Value>,
}

impl Updater {
    pub fn new(service: Service, data: &std::path::Path, pending: Option<(bool, bool)>) -> Self {
        let (tx, rx) = channel();
        let client = Client::installed().ok();
        let this = Self {
            notes: notes::Reminder::new(data, client.is_some(), env!("ATD_APP_VERSION")),
            client,
            service,
            maintenance: pending.map(maintenance::Pending::new),
            guard: quit_guard::Guard::default(),
            tx,
            rx,
            busy: Cell::new(false),
            cancelled: RefCell::default(),
            ready: RefCell::default(),
            state: RefCell::new(json!({"phase":"idle"})),
        };
        if let Some(client) = this.client.clone() {
            if pending.is_some_and(|(_, check)| check) {
                this.download(client, false);
            } else {
                this.spawn("atd-update-recovery", move |tx, _| {
                    let _ = tx.send(ResultEvent::Checked(client.recover(), false));
                });
            }
        }
        this
    }
    pub fn about(&self) -> Value {
        json!({"version":env!("ATD_APP_VERSION"),"build":env!("ATD_APP_BUILD_NUMBER"),"updates":self.client.is_some()})
    }
    fn spawn(
        &self,
        name: &str,
        work: impl FnOnce(Sender<ResultEvent>, Arc<AtomicBool>) + Send + 'static,
    ) {
        if self.busy.replace(true) {
            return;
        }
        let cancel = Arc::new(AtomicBool::new(false));
        self.cancelled.replace(cancel.clone());
        let tx = self.tx.clone();
        if let Err(e) = std::thread::Builder::new()
            .name(name.into())
            .spawn(move || work(tx, cancel))
        {
            self.busy.set(false);
            show_error(None, &format!("Cannot start Windows updater: {e}"));
        }
    }
    pub fn post(&self, window: &Window, method: &str, locale: Locale) -> bool {
        if !matches!(method, "update.check" | "update.install")
            || !matches!(window.surface, Surface::Settings | Surface::Panel)
        {
            return false;
        }
        let Some(client) = self.client.clone() else {
            return true;
        };
        if self.pending().is_some() {
            return true;
        }
        let owner = window.hwnd.get();
        if self.busy.get() {
            let prompt = locale
                .text("windows.updater.cancelPreparation")
                .unwrap_or("Cancel update preparation?");
            if method == "update.check"
                && matches!(
                    self.state.borrow()["phase"].as_str(),
                    Some("downloading" | "preparing")
                )
                && confirm(owner, prompt)
            {
                self.cancelled.borrow().store(true, Ordering::Release);
            }
            return true;
        }
        let ready = self.ready.borrow().clone();
        if let Some(asset) = ready {
            self.offer(owner, asset, client, locale);
        } else if method == "update.check" {
            self.download(client, true);
        }
        true
    }
    fn download(&self, client: Client, interactive: bool) {
        self.spawn("atd-update-download", move |tx, cancel| {
            let result = client.check(&Download::new(cancel), |phase| {
                let _ = tx.send(ResultEvent::Phase(phase));
            });
            let _ = tx.send(ResultEvent::Checked(result, interactive));
        });
    }
    fn offer(&self, owner: HWND, asset: Asset, client: Client, locale: Locale) -> bool {
        let prompt = locale
            .text("windows.updater.restartToInstall")
            .unwrap_or("Restart Atd to install %@? Atd will defer while tasks are running.")
            .replace("%@", &asset.version);
        if !confirm(owner, &prompt) {
            return false;
        }
        let maintenance = self.pending().is_some();
        self.spawn("atd-update-verification", move |tx, cancel| {
            let _ = tx.send(ResultEvent::Phase(Phase::Preparing(asset.version.clone())));
            let result = client.prepare(asset).and_then(|ready| {
                if cancel.load(Ordering::Acquire) {
                    Err("Update cancelled.".into())
                } else {
                    Ok(ready)
                }
            });
            let _ = tx.send(ResultEvent::Prepared(result, maintenance));
        });
        true
    }
    pub fn note_post(&self, app: &App, window: &Window, method: &str, value: &Value) {
        let Some(version) = value["version"].as_str() else {
            return;
        };
        if method == "update.releaseNotesShown"
            && window.surface == Surface::Panel
            && window.visible()
            && self.state.borrow()["phase"] == "idle"
        {
            self.notes.acknowledge(version);
        } else if method == "update.dismissReleaseNotes"
            && matches!(window.surface, Surface::Settings | Surface::Panel)
            && self.notes.dismiss(version)
        {
            app.send(
                &Surface::Panel,
                "update.releaseNotes",
                json!({"version":null}),
                true,
            );
        }
    }
    pub fn tick(&self, app: &App) {
        if self.notes.visibility(
            app.windows
                .get(&Surface::Panel)
                .is_some_and(|w| w.visible()),
        ) {
            app.send(
                &Surface::Panel,
                "update.releaseNotes",
                json!({"version":null}),
                true,
            );
        }
        while let Ok(event) = self.rx.try_recv() {
            match event {
                ResultEvent::Phase(p) => self.publish(
                    app,
                    match p {
                        Phase::Download(version, percent) => {
                            json!({"phase":"downloading","version":version,"percent":percent})
                        }
                        Phase::Verified {version,downloaded,canonicalized} => {
                            if let Some(request) = self.pending() {
                                request.evidence.replace(Some(json!({
                                    "version": version, "downloaded": downloaded, "canonicalized": canonicalized
                                })));
                            }
                            continue;
                        }
                        Phase::Preparing(version) => json!({"phase":"preparing","version":version}),
                    },
                ),
                ResultEvent::Checked(result, interactive) => {
                    self.busy.set(false);
                    let up_to_date = matches!(&result, Ok(None));
                    let ready = match result {
                        Ok(asset) => asset,
                        Err(e) => {
                            if self.pending().is_some() {
                                self.fail_request(app, e.clone());
                            }

                            if interactive {
                                show_error(None, &e);
                            } else {
                                eprintln!("Atd update recovery: {e}");
                            }
                            None
                        }
                    };
                    let phase = ready.as_ref().map_or_else(
                        || json!({"phase":"idle"}),
                        |a| json!({"phase":"ready","version":a.version}),
                    );
                    self.ready.replace(ready);
                    self.publish(app, phase);
                    if interactive && up_to_date {
                        let text = app
                            .language
                            .get()
                            .text("windows.updater.upToDate")
                            .unwrap_or("Atd is up to date.");
                        // SAFETY: The information dialog runs on the application's STA.
                        unsafe {
                            MessageBoxW(None, &HSTRING::from(text), w!("Atd"), MB_OK | MB_ICONINFORMATION);
                        }
                    }
                }
                ResultEvent::Prepared(result, maintenance) => {
                    self.busy.set(false);
                    if maintenance && self.pending().is_none() {
                        self.restore_ready(app);
                        continue;
                    }
                    let result = result.and_then(|next| {
                        let pending = self.pending();
                        if let Some(p) = pending {
                            p.before_handoff()?;
                        }
                        let restart = pending.is_none_or(|m| m.restart);
                        let version = next.version.clone();
                        let mut result_file = None;
                        self.guard.with_lease(&self.service, || {
                            result_file = next.start(restart)?;
                            Ok(())
                        })?;
                        if let (Some(request), Some(path)) = (pending, result_file) {
                            request.outcome.replace(Some((version, path)));
                        }
                        if let Some(p) = pending {
                            p.finish(Ok(()));
                        }
                        app.exit();
                        Ok(())
                    });
                    if let Err(e) = result {
                        self.restore_ready(app);
                        if self.pending().is_some() {
                            self.fail_request(app, e);
                            continue;
                        }
                        show_error(None, &e);
                    }
                }
            }
        }
        if !app.quitting.get()
            && let Some(pending) = self.pending()
            && let Err(e) = pending.tick(self, app)
        {
            self.fail_request(app, e);
        }
    }
    fn pending(&self) -> Option<&maintenance::Pending> {
        self.maintenance.as_ref().filter(|p| !p.done.get())
    }
    fn fail_request(&self, app: &App, error: String) {
        if let Some(pending) = self.pending() {
            self.cancelled.borrow().store(true, Ordering::Release);
            pending.finish(Err(error));
            app.show_panel(false);
        }
    }
    fn restore_ready(&self, app: &App) {
        if let Some(asset) = self.ready.borrow().clone() {
            self.publish(app, json!({"phase":"ready","version":asset.version}));
        }
    }
    fn publish(&self, app: &App, state: Value) {
        self.state.replace(state.clone());
        app.broadcast("update.state", state, true);
    }
}
impl Drop for Updater {
    fn drop(&mut self) {
        self.cancelled.borrow().store(true, Ordering::Release);
    }
}
fn confirm(owner: HWND, message: &str) -> bool {
    // SAFETY: The HWND belongs to the initiating window on this STA. Cancel is the default.
    unsafe {
        MessageBoxW(
            Some(owner),
            &HSTRING::from(message),
            w!("Atd"),
            MB_OKCANCEL | MB_DEFBUTTON2 | MB_ICONQUESTION,
        ) == IDOK
    }
}
