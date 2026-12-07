use crate::app::module_windows::{Caller, ModuleWindows};
use ai_win_core::capabilities::{
    arbiter::DeviceArbiter,
    registry::{Registry, permits_module_source},
    surfaces::{RendererSurface, SurfaceEvent},
};
pub use ai_win_relay::renderer_calls::RendererCall;
pub use ai_win_relay::service_operations::{Invocation, ServiceOperation};
use ai_win_relay::{
    RelayState,
    control_inbox::ComputerEvent,
    control_stream::{ControlAnnouncements, ControlReply},
};
use serde_json::Value;
use std::sync::Arc;
use windows::Win32::Foundation::HWND;

#[derive(Clone)]
pub struct Context {
    pub relay: Arc<RelayState>,
    pub devices: DeviceArbiter,
    pub windows: ModuleWindows,
    /// Thread-safe notification for work a module has queued for its STA tick.
    pub wake: Arc<dyn Fn() + Send + Sync>,
}

pub type Register = fn(&Context) -> Result<Option<Box<dyn Extension>>, String>;

/// The active authenticated control connection on the shell STA.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ServiceConnectionChange {
    Connected(u64),
    Disconnected(u64),
}

/// The STA callback hands long requests to the provider's worker. Only one registered
/// provider can own the authenticated computer stream for this shell.
pub trait ComputerModule {
    fn hello(&self) -> Option<Value>;
    fn receive(&self, event: ComputerEvent);
}

pub trait Extension {
    fn calls(&self) -> &[&'static str] {
        &[]
    }
    fn posts(&self) -> &[&'static str] {
        &[]
    }
    fn operations(&self) -> &[&'static str] {
        &[]
    }
    fn call(&self, _: &Caller, _: &str, _: &Value) -> Result<Value, String> {
        Err("Unsupported call".into())
    }
    /// Return to the STA after admitting long-running work. Check the reply before
    /// starting each deferred side effect in addition to provider-specific authorization.
    fn start_call(&self, caller: &Caller, name: &str, args: &Value, reply: RendererCall) {
        reply.complete(self.call(caller, name, args));
    }
    fn post(&self, _: &Caller, _: &str, _: &Value) -> Result<(), String> {
        Err("Unsupported post".into())
    }
    fn operation(
        &self,
        _: HWND,
        _: &str,
        _: &Value,
        _: &Value,
        _: &Invocation,
    ) -> Result<Value, String> {
        Err("Unsupported operation".into())
    }
    /// A deferred provider retains the one-shot reply and returns to the STA after admission.
    fn start_operation(
        &self,
        owner: HWND,
        op: &str,
        input: &Value,
        consumer: &Value,
        reply: ServiceOperation,
    ) {
        super::cancellation::run_sync(owner, reply, |invocation| {
            self.operation(owner, op, input, consumer, invocation)
        });
    }
    fn service_connection(&self, _: ServiceConnectionChange) {}
    fn control(&self, _: &Value, _: &ControlReply) {}
    fn surface_event(&self, _: &SurfaceEvent) {}
    /// The current panel task feeds notifications, computer use, and task activity independently.
    fn shown_task(&self, _: &Caller, _: Option<&str>) {}
    fn tick(&self) {}
    fn shutdown(&self) {}
    fn startup_status(&self) -> Option<ai_win_core::diagnostics::startup::Startup> {
        None
    }
    fn widgets_available(&self) -> bool {
        false
    }
    fn computer(&self) -> Option<&dyn ComputerModule> {
        None
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum Domain {
    Surfaces,
    Computer,
    SystemIntegration,
}

struct Registered {
    ext: Box<dyn Extension>,
    windows: ModuleWindows,
    domain: Domain,
}

impl Registered {
    fn accepts(&self, caller: &Caller, name: &str) -> bool {
        use crate::win32::Surface;
        let role = match caller.surface {
            Surface::Panel => RendererSurface::Panel,
            Surface::Settings => RendererSurface::Settings,
            Surface::Onboarding => RendererSurface::Onboarding,
            _ => return false,
        };
        permits_module_source(name, Some(role)) && self.windows.admits(caller)
    }
}

pub struct ShellModules {
    entries: Vec<Registered>,
    registry: Registry,
    computer: Option<usize>,
    closed: std::cell::Cell<bool>,
}

impl ShellModules {
    pub(super) fn register(
        context: &Context,
        groups: &[(Domain, &[Register])],
    ) -> Result<Self, String> {
        let mut modules = Self {
            entries: Vec::new(),
            registry: Registry::default(),
            computer: None,
            closed: std::cell::Cell::new(false),
        };
        for &(domain, registrations) in groups {
            let windows = match domain {
                Domain::Surfaces => context.windows.for_surfaces(),
                Domain::Computer => context.windows.for_computer(),
                Domain::SystemIntegration => context.windows.for_system_integration(),
            };
            let ctx = Context {
                windows,
                ..context.clone()
            };
            for probe in registrations {
                let Some(ext) = probe(&ctx)? else { continue };
                let idx = modules.entries.len();
                // The factory may already own a worker. Include it in rollback before validation.
                modules.entries.push(Registered {
                    ext,
                    domain,
                    windows: ctx.windows.clone(),
                });
                let ext = &modules.entries[idx].ext;
                let owns_computer = ext.computer().is_some();
                if owns_computer && (domain != Domain::Computer || modules.computer.is_some()) {
                    return Err("Conflicting computer host registration".into());
                }
                modules
                    .registry
                    .register(idx, ext.calls(), ext.posts(), ext.operations())?;
                if owns_computer {
                    modules.computer = Some(idx);
                }
            }
        }
        Ok(modules)
    }

    pub fn startup_status(&self) -> ai_win_core::diagnostics::startup::Startup {
        self.entries
            .iter()
            .filter(|e| e.domain == Domain::SystemIntegration)
            .find_map(|e| e.ext.startup_status())
            .unwrap_or(ai_win_core::diagnostics::startup::Startup::Unknown(
                "provider_unavailable",
            ))
    }

    pub fn widgets_available(&self) -> bool {
        self.entries
            .iter()
            .any(|e| e.domain == Domain::SystemIntegration && e.ext.widgets_available())
    }

    pub fn has_computer(&self) -> bool {
        self.computer.is_some()
    }

    fn computer_module(&self) -> Option<&dyn ComputerModule> {
        self.entries.get(self.computer?)?.ext.computer()
    }

    pub fn computer(&self, event: ComputerEvent) {
        if let Some(provider) = self.computer_module() {
            provider.receive(event);
        } else if let ComputerEvent::Request(request) = event {
            request.complete(Err(serde_json::json!({
                "code": "hostUnavailable", "message": "The computer host is unavailable."
            })));
        }
    }

    pub fn announcements(&self) -> ControlAnnouncements {
        ControlAnnouncements {
            modules: self.registry.declarations(),
            computer_hello: self.computer_module().and_then(ComputerModule::hello),
            system_proxy: None,
        }
    }

    pub fn has_call(&self, name: &str) -> bool {
        self.registry.call(name).is_some()
    }

    pub fn start_call(&self, caller: &Caller, name: &str, args: &Value, reply: RendererCall) {
        let entry = self
            .registry
            .call(name)
            .and_then(|i| self.entries.get(i))
            .filter(|entry| entry.accepts(caller, name));
        if let Some(entry) = entry {
            entry.ext.start_call(caller, name, args, reply);
        } else {
            reply.complete(Err(
                "This native call is unavailable from this document".into()
            ));
        }
    }

    pub fn post(&self, caller: &Caller, name: &str, args: &Value) -> Result<(), String> {
        if name == "task.shown" {
            let mut delivered = false;
            for entry in self
                .entries
                .iter()
                .filter(|entry| entry.accepts(caller, name))
            {
                entry.ext.shown_task(caller, args["taskId"].as_str());
                delivered = true;
            }
            return delivered
                .then_some(())
                .ok_or("No module accepts this panel observation".into());
        }
        let entry = self
            .registry
            .post(name)
            .and_then(|i| self.entries.get(i))
            .filter(|entry| entry.accepts(caller, name))
            .ok_or("This native post is unavailable from this document")?;
        entry.ext.post(caller, name, args)
    }

    pub(super) fn start_operation(
        &self,
        owner: HWND,
        op: &str,
        input: &Value,
        consumer: &Value,
        reply: ServiceOperation,
    ) {
        if let Some(entry) = self
            .registry
            .operation(op)
            .and_then(|i| self.entries.get(i))
        {
            entry.ext.start_operation(owner, op, input, consumer, reply);
        } else {
            reply.complete(Err("Shell capability is unavailable".into()));
        }
    }

    pub fn control(&self, frame: &Value, reply: &ControlReply) {
        for entry in &self.entries {
            entry.ext.control(frame, reply);
        }
    }

    pub(super) fn service_connection(&self, change: ServiceConnectionChange) {
        for entry in &self.entries {
            entry.ext.service_connection(change);
        }
    }

    pub fn surface_event(&self, event: &SurfaceEvent) {
        for entry in &self.entries {
            if entry.windows.allows(event.surface) {
                entry.ext.surface_event(event);
            }
        }
    }

    pub fn tick(&self) {
        for entry in &self.entries {
            entry.ext.tick();
        }
    }

    pub fn shutdown(&self) {
        if self.closed.replace(true) {
            return;
        }
        for entry in self.entries.iter().rev() {
            entry.ext.shutdown();
        }
    }
}

impl Drop for ShellModules {
    fn drop(&mut self) {
        self.shutdown();
    }
}
