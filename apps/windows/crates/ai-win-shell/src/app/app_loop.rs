use super::{
    activation_inbox::Control,
    deferred::Deferred,
    file_imports::FileImports,
    module_windows::ModuleWindows,
    platform::{Apartment, renderer_source, show_error, system_locale},
    renderer::{self, Session},
    single_instance::{self, Instance},
    user_apps::UserApps,
};
use crate::{
    capabilities::Host,
    lifecycle::{
        self, ServiceSupervisor,
        add_files_handoff::{Entry, Imports},
    },
    win32::{
        AppearanceWatcher, PanelPreferences, Surface, SystemAppearance, Window, WindowManager,
        windows::{WindowSpec, monitor_at_cursor, set_topmost},
        wndproc,
    },
};
use ai_win_core::{
    capabilities::surfaces::{RendererSurface, WakeGate},
    localization::Locale,
};
use ai_win_relay::{RelayState, RendererSource, environment};
use serde_json::Value;
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, HashMap, VecDeque},
    path::PathBuf,
    rc::Rc,
    sync::Arc,
};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment;
use windows::Win32::{
    Foundation::{LPARAM, WPARAM},
    System::Threading::GetCurrentThreadId,
    UI::WindowsAndMessaging::*,
};

pub(super) const WAKE: u32 = WM_APP + 1;

pub fn run() -> Result<(), String> {
    let entry = Entry::parse()?;
    let pending_update = match &entry {
        Entry::InstallPending { restart, check } => Some((*restart, *check)),
        _ => None,
    };
    let Some(instance) = single_instance::claim(entry.forwarded().as_ref())? else {
        if pending_update.is_some() {
            return Err("Use Settings to install the pending update while Atd is open.".into());
        }
        return Ok(());
    };
    let _session = atd_install::transition::claim_shell()?;
    if !cfg!(debug_assertions) {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        atd_install::webview::ensure(exe.parent().ok_or("Missing Atd install directory.")?)?;
    }
    let _apartment = Apartment::open()?;
    wndproc::register().map_err(|error| error.to_string())?;
    let data = lifecycle::data_dir()?;
    let source = renderer_source()?;
    let relay = RelayState::new()?;
    let supervisor = ServiceSupervisor::start(data.clone(), relay.clone())?;
    // SAFETY: PeekMessage creates a thread queue before WebView or background callbacks post to it.
    let thread = unsafe {
        let _ = PeekMessageW(&mut MSG::default(), None, 0, 0, PM_NOREMOVE);
        GetCurrentThreadId()
    };
    let wake_gate = Arc::new(WakeGate::default());
    let producer = wake_gate.clone();
    let wake: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
        producer.request(|| {
            // SAFETY: The application thread has a GUI message queue and the message has no pointers.
            unsafe { PostThreadMessageW(thread, WAKE, WPARAM(0), LPARAM(0)) }.is_ok()
        });
    });
    let module_windows = ModuleWindows::default();
    let host = Host::new(
        relay.clone(),
        data.clone(),
        supervisor.health(),
        module_windows.clone(),
        wake.clone(),
    )?;
    let explorer_imports = Imports::new(
        crate::capabilities::client::Service::new(relay.clone())?,
        wake.clone(),
    )?;
    let background = entry.background();
    if let Entry::Files(ticket) = entry {
        explorer_imports.accept(ticket);
    }
    let app = Rc::new(App {
        updater: crate::updater::Updater::new(
            crate::capabilities::client::Service::new(relay.clone())?,
            &data,
            pending_update,
        ),
        explorer_imports,
        background,
        imports: FileImports::new(host.drop_importer(), wake.clone()),
        user_apps: UserApps::new(relay.clone(), wake.clone())?,
        host,
        module_windows,
        deferred: Deferred::default(),
        supervisor,
        data: data.clone(),
        source,
        relay,
        wake,
        windows: WindowManager::default(),
        prefs: RefCell::new(PanelPreferences::load(&data)),
        sessions: RefCell::default(),
        renderer_env: RefCell::default(),
        appearance: RefCell::new(SystemAppearance::read()),
        watcher: AppearanceWatcher::start(),
        override_dark: Cell::new(None),
        language: Cell::new(system_locale()),
        startup_resolved: Cell::new(false),
        states: RefCell::default(),
        settings_presentations: RefCell::default(),
        quitting: Cell::new(false),
        startup_error: RefCell::default(),
    });
    app.module_windows.bind(&app);
    let result = app
        .prepare_panel()
        .and_then(|()| super::message_loop::run(&app, &instance, &wake_gate));
    app.begin_quit();
    for window in app.windows.all() {
        app.module_windows.closed(&app, &window.surface);
    }
    app.module_windows.dispatch(&app);
    app.host.shutdown();
    drop(app.sessions.take());
    app.windows.close_all();
    crate::win32::guide::shutdown();
    result?;
    let error = app.startup_error.take();
    error.map_or(Ok(()), Err)
}

pub struct App {
    pub updater: crate::updater::Updater,
    pub host: Host,
    pub module_windows: ModuleWindows,
    pub deferred: Deferred,
    pub supervisor: ServiceSupervisor,
    pub data: PathBuf,
    pub source: RendererSource,
    pub relay: Arc<RelayState>,
    pub wake: Arc<dyn Fn() + Send + Sync>,
    pub windows: WindowManager,
    pub prefs: RefCell<PanelPreferences>,
    pub sessions: RefCell<HashMap<Surface, Session>>,
    pub renderer_env: RefCell<Option<ICoreWebView2Environment>>,
    pub appearance: RefCell<SystemAppearance>,
    pub override_dark: Cell<Option<bool>>,
    pub language: Cell<Locale>,
    pub startup_resolved: Cell<bool>,
    pub imports: FileImports,
    explorer_imports: Imports,
    pub(super) background: bool,
    pub user_apps: UserApps,
    pub states: RefCell<BTreeMap<String, Value>>,
    pub settings_presentations: RefCell<VecDeque<(&'static str, Value)>>,
    pub quitting: Cell<bool>,
    startup_error: RefCell<Option<String>>,
    watcher: Option<AppearanceWatcher>,
}

impl App {
    fn prepare_panel(self: &Rc<Self>) -> Result<(), String> {
        let panel = self.make_window(WindowSpec {
            surface: Surface::Panel,
            title: "Atd",
            size: None,
            minimum: None,
            presentation: Default::default(),
        })?;
        set_topmost(panel.hwnd.get(), self.prefs.borrow().pinned());
        let app = Rc::downgrade(self);
        panel.enable_drop(Rc::new(move |admission| {
            app.upgrade()
                .is_some_and(|app| app.imports.admit_drop(&app, admission))
        }))?;
        self.set_shell_language(self.language.get());
        if !self.background {
            self.windows.show(&panel, false);
        }
        let weak = Rc::downgrade(self);
        environment::create_renderer_environment(&self.data, move |env| {
            if let Some(app) = weak.upgrade()
                && !app.quitting.get()
            {
                let result = env.map_err(|error| error.to_string()).and_then(|env| {
                    app.renderer_env.replace(Some(env));
                    renderer::attach(&app, &panel, "ai-app://renderer/".to_owned())
                });
                if let Err(error) = result {
                    app.deferred.submit_failure(&app, &panel, error);
                }
            }
        })
        .map_err(|error| error.to_string())
    }

    pub fn make_window(self: &Rc<Self>, spec: WindowSpec<'_>) -> Result<Rc<Window>, String> {
        let weak = Rc::downgrade(self);
        let window = self.windows.create(
            spec,
            &self.prefs.borrow(),
            Rc::new(move |window, event| {
                if let Some(app) = weak.upgrade()
                    && !app.quitting.get()
                {
                    app.on_window_event(window, event);
                }
            }),
        )?;
        window.set_appearance(&self.appearance.borrow(), self.override_dark.get());
        let key = if window.surface == Surface::Settings {
            "window.settings.loading"
        } else {
            "window.panel.loading"
        };
        window
            .loading_label
            .set(self.language.get().text(key).unwrap_or("Atd"));
        self.module_windows.opened(self, &window);
        Ok(window)
    }

    pub fn window_failed(&self, surface: &Surface, error: String) {
        if self.quitting.get() {
            return;
        }
        if *surface == Surface::Panel {
            self.startup_error.replace(Some(error));
            self.exit();
        } else {
            let owner = self
                .windows
                .get(&Surface::Panel)
                .map(|window| window.hwnd.get());
            self.close(surface);
            show_error(owner, &error);
        }
    }

    pub fn close(&self, surface: &Surface) {
        self.module_windows.closed(self, surface);
        let session = self.sessions.borrow_mut().remove(surface);
        if let Some(Session::Renderer(renderer)) = &session {
            renderer.close_replies();
        }
        drop(session);
        self.windows.close(surface);
        self.user_apps.close(self, surface);
        if *surface == Surface::Settings {
            self.settings_presentations.borrow_mut().clear();
        }
    }

    fn begin_quit(&self) {
        if !self.quitting.replace(true) {
            self.host.begin_quit();
        }
    }

    pub fn exit(&self) {
        self.begin_quit();
        // SAFETY: Quit applies to the shell's own STA message queue.
        unsafe { PostQuitMessage(0) };
    }

    pub fn show_panel(&self, focus: bool) {
        if let Some(panel) = self.windows.get(&Surface::Panel) {
            if !panel.visible()
                && let Some(monitor) = monitor_at_cursor()
            {
                let frame = Surface::Panel.frame(&monitor, &self.prefs.borrow(), None);
                self.windows.place(&panel, frame);
            }
            self.windows.show(&panel, focus);
        }
    }

    pub(super) fn tick(self: &Rc<Self>, instance: &Instance) {
        while let Some(control) = instance.take_control() {
            match control {
                Control::ShowPanel => Imports::show(self),
                Control::WidgetBoard => {
                    #[cfg(feature = "win11-widgets-board")]
                    self.host.widget_board_activation();
                }
            }
        }
        while self.explorer_imports.has_room()
            && let Some(ticket) = instance.take_import()
        {
            self.explorer_imports.accept(ticket);
            Imports::show(self);
        }
        self.updater.tick(self);
        if self.quitting.get() {
            return;
        }
        self.explorer_imports.tick(self);
        if self
            .watcher
            .as_ref()
            .is_some_and(AppearanceWatcher::changed)
        {
            self.refresh_appearance();
        }
        self.imports.drain(self);
        self.user_apps.drain(self);
        self.module_windows.dispatch(self);
        let panel = self.module_windows.owner(RendererSurface::Panel).ok();
        let owner = panel.as_ref().map(|panel| panel.hwnd).unwrap_or_default();
        let visible = panel.is_some_and(|panel| panel.visible);
        for (key, data) in self.host.tick(owner, visible, |request| {
            if request["kind"] == "plugin" {
                request["pluginId"]
                    .as_str()
                    .is_some_and(|id| self.module_windows.open_plugin_settings(id).is_ok())
            } else {
                self.present_settings(request)
            }
        }) {
            self.broadcast(&key, data, renderer::persistent_event(&key));
        }
    }
}
