mod delivery;
mod navigation_lock;
mod renderer_session;
mod request_body;
mod request_forward;
mod resource_handler;
mod stream_body;
mod user_app_bridge;

use std::{cell::RefCell, rc::Rc, sync::Arc, time::Instant};

use webview2_com::{
    AddScriptToExecuteOnDocumentCreatedCompletedHandler, CoTaskMemPWSTR,
    Microsoft::Web::WebView2::Win32::*, WebMessageReceivedEventHandler,
};
use windows::core::{HSTRING, PWSTR, Result};

use crate::{RelayState, request_gate::trusted_source};
pub use delivery::Responder;
use navigation_lock::{ExternalLink, NavigationLock, Subscription};
pub use renderer_session::{RendererCallbacks, RendererSession};
use request_forward::Page;
use resource_handler::Resources;
pub use user_app_bridge::{UserAppCallbacks, UserAppSession};

const MAX_BRIDGE_JSON_BYTES: usize = 96 * 1024 * 1024;

pub(crate) type Wake = Arc<dyn Fn() + Send + Sync>;
type MessageCallback = Rc<dyn Fn(&str)>;

pub(crate) struct WebView {
    pub web: ICoreWebView2,
    pub resources: Rc<Resources>,
    subscriptions: RefCell<Vec<Subscription>>,
    health: Rc<RefCell<crate::navigation_health::NavigationHealth>>,
    wake: Wake,
}

impl WebView {
    fn configure(
        environment: &ICoreWebView2Environment,
        controller: &ICoreWebView2Controller,
        relay: Arc<RelayState>,
        wake: Wake,
    ) -> Result<Rc<Self>> {
        // SAFETY: The owner calls attach on the STA that created this controller.
        let web = unsafe {
            let web = controller.CoreWebView2()?;
            let settings = web.Settings()?;
            settings.SetAreHostObjectsAllowed(false)?;
            settings.SetIsWebMessageEnabled(true)?;
            settings.SetAreDefaultScriptDialogsEnabled(false)?;
            settings.SetIsStatusBarEnabled(false)?;
            settings.SetIsBuiltInErrorPageEnabled(false)?;
            settings.SetAreDevToolsEnabled(cfg!(debug_assertions))?;
            web
        };
        let resources = Rc::new(Resources::new(
            relay,
            environment.clone(),
            Arc::clone(&wake),
        ));
        Ok(Rc::new(Self {
            web,
            resources,
            subscriptions: RefCell::default(),
            health: Rc::default(),
            wake,
        }))
    }

    fn attach(
        self: &Rc<Self>,
        page: Page,
        reset: Rc<dyn Fn()>,
        external: Option<ExternalLink>,
        message: MessageCallback,
    ) -> Result<()> {
        let origin = page.origin().to_owned();
        let lock = Rc::new(NavigationLock::new(origin.clone()));
        let owner = Rc::downgrade(self);
        let on_failure = Rc::new(move |kind| {
            if let Some(view) = owner.upgrade() {
                view.health.borrow_mut().process_failed(
                    kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
                    Instant::now(),
                );
                (view.wake)();
            }
        });
        lock.install(
            &self.web,
            &mut self.subscriptions.borrow_mut(),
            reset,
            external,
            on_failure,
            self.health.clone(),
        )?;
        self.resources
            .install(&self.web, page, lock, &mut self.subscriptions.borrow_mut())?;
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
            if let (Some(web), Some(args)) = (sender, args) {
                // SAFETY: WebMessageReceived on the core WebView reports its top-level document.
                // Frame web messages have a separate COM event and are never subscribed here.
                let (source, current) = unsafe {
                    (
                        web_string(|out| args.Source(out))?,
                        web_string(|out| web.Source(out))?,
                    )
                };
                if trusted_source(&source, &origin) && trusted_source(&current, &origin) {
                    // SAFETY: Args belong to this STA and the WebView2 allocator owns the output.
                    let json = unsafe { web_string(|out| args.WebMessageAsJson(out))? };
                    if json.len() <= MAX_BRIDGE_JSON_BYTES {
                        message(&json);
                    }
                }
            }
            Ok(())
        }));
        let mut token = 0;
        // SAFETY: The handler and args are bound to the controller's owning STA.
        unsafe { self.web.add_WebMessageReceived(&handler, &mut token)? };
        self.subscriptions
            .borrow_mut()
            .push(Subscription::Message(token));
        Ok(())
    }

    fn pump_resources(&self) -> std::result::Result<(), String> {
        let reload = self.health.borrow_mut().take(Instant::now())?;
        if reload {
            // SAFETY: The host pumps on its WebView STA, outside the failure callback.
            unsafe { self.web.Reload() }
                .map_err(|error| format!("WebView2 reload failed: {error}"))?;
        }
        self.resources.pump();
        Ok(())
    }

    fn navigate_after_script(self: &Rc<Self>, script: &str, uri: String) -> Result<()> {
        let owner = Rc::downgrade(self);
        let handler = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(
            move |status, _| {
                if let Some(owner) = owner.upgrade() {
                    let result = status.and_then(|()| {
                        // SAFETY: Registration and navigation run on this controller's STA.
                        unsafe { owner.web.Navigate(&HSTRING::from(uri)) }
                    });
                    if let Err(error) = result {
                        owner
                            .health
                            .borrow_mut()
                            .fail(format!("WebView2 could not start the document: {error}"));
                        (owner.wake)();
                    }
                }
                Ok(())
            },
        ));
        // SAFETY: Invoke on the STA while the script and completion interface are valid.
        unsafe {
            self.web
                .AddScriptToExecuteOnDocumentCreated(&HSTRING::from(script), &handler)
        }
    }
}

impl Drop for WebView {
    fn drop(&mut self) {
        self.resources.abort_pending();
        for subscription in self.subscriptions.get_mut().drain(..) {
            subscription.remove(&self.web);
        }
    }
}

pub(crate) fn web_string(get: impl FnOnce(*mut PWSTR) -> Result<()>) -> Result<String> {
    let mut pointer = PWSTR::null();
    let result = get(&mut pointer);
    let owned = CoTaskMemPWSTR::from(pointer);
    result?;
    Ok(owned.to_string())
}
