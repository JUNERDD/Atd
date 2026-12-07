use super::{
    client::Service,
    shell_modules::{Context, Extension, Register, ServiceConnectionChange},
};
use crate::{
    app::module_windows::Caller,
    lifecycle::{explorer_sparse, readiness::Readiness, startup, system_activity::SystemActivity},
};
use ai_win_core::diagnostics::startup::Startup;
use serde_json::{Value, json};

pub(super) const REGISTRATIONS: &[Register] = &[register, crate::widgets::register];

struct Lifecycle {
    activity: SystemActivity,
    readiness: Readiness,
}

fn register(ctx: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    let _ = std::thread::Builder::new()
        .name("windows-explorer-registration".into())
        .spawn(|| {
            if let Ok(_apartment) = explorer_sparse::DeploymentApartment::open()
                && let Err(error) = explorer_sparse::refresh()
            {
                eprintln!("Atd Explorer integration: {error}");
            }
        });
    let api = Service::new(ctx.relay.clone())?;
    Ok(Some(Box::new(Lifecycle {
        activity: SystemActivity::new(api, ctx.wake.clone())?,
        readiness: Readiness::new(),
    })))
}

impl Extension for Lifecycle {
    fn calls(&self) -> &[&'static str] {
        &["app.setOpenAtLogin"]
    }

    fn call(&self, _: &Caller, _: &str, args: &Value) -> Result<Value, String> {
        let open = args["open"]
            .as_bool()
            .ok_or("Missing startup preference.")?;
        Ok(json!({ "open": startup::set(open)? }))
    }

    fn service_connection(&self, change: ServiceConnectionChange) {
        self.activity.connection(change);
    }

    fn startup_status(&self) -> Option<Startup> {
        Some(startup::status())
    }

    fn ocr_status(&self) -> Option<ai_win_core::diagnostics::readiness::OcrLanguages> {
        Some(self.readiness.ocr())
    }

    fn tick(&self) {
        self.activity.tick();
        self.readiness.tick();
    }

    fn shutdown(&self) {
        self.activity.shutdown();
    }
}
