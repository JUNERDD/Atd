use super::{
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
    lifecycle::{self, ServiceSupervisor},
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

const WAKE: u32 = WM_APP + 1;

pub fn run() -> Result<(), String> {
    let Some(instance) = single_instance::claim()? else {
        return Ok(());
    };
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
    let app = Rc::new(App {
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
        .and_then(|()| message_loop(&app, &instance, &wake_gate));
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
        self.windows.show(&panel, false);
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

    fn tick(self: &Rc<Self>, instance: &Instance) {
        if instance.take_show_panel() {
            self.show_panel(true);
        }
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

fn message_loop(app: &Rc<App>, instance: &Instance, wake: &WakeGate) -> Result<(), String> {
    // SAFETY: A thread timer uses the calling STA's message queue and passes no function pointer.
    let timer = unsafe { SetTimer(None, 0, 100, None) };
    if timer == 0 {
        return Err("The Windows shell could not start its message timer.".into());
    }
    let result = loop {
        let mut msg = MSG::default();
        // SAFETY: GetMessageW initializes the stack MSG and filters no window messages out.
        match unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 {
            -1 => break Err(windows::core::Error::from_thread().to_string()),
            0 => break Ok(()),
            _ => {}
        }
        let own_timer = msg.message == WM_TIMER && msg.wParam.0 == timer && msg.lParam.0 == 0;
        if msg.hwnd.is_invalid() && (msg.message == WAKE || own_timer) {
            wake.begin_turn();
            if app.quitting.get() {
                continue;
            }
            app.deferred.run_signals(app);
            if app.quitting.get() {
                continue;
            }
            app.tick(instance);
            app.deferred.run(app);
            let surfaces: Vec<_> = app.sessions.borrow().keys().cloned().collect();
            for surface in surfaces {
                let session = app.sessions.borrow().get(&surface).cloned();
                if let Some(session) = session
                    && let Err(error) = session.pump()
                {
                    app.window_failed(&surface, error);
                    if app.quitting.get() {
                        break;
                    }
                }
            }
        } else {
            // SAFETY: TranslateMessage and DispatchMessageW consume the message just returned.
            unsafe {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    };
    // SAFETY: The timer is released from the same thread on which it was created.
    let _ = unsafe { KillTimer(None, timer) };
    result
}
