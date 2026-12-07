use super::shell_modules::{Context, Domain, Extension, Register, ShellModules};
use crate::{
    app::module_windows::{Caller, ModuleWindows},
    win32::Surface,
};
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use ai_win_relay::{RelayState, renderer_calls::RendererCalls};
use serde_json::{Value, json};
use std::sync::Arc;

struct Echo;

impl Extension for Echo {
    fn calls(&self) -> &[&'static str] {
        &["toolbar.set"]
    }
    fn call(&self, _: &Caller, name: &str, args: &Value) -> Result<Value, String> {
        Ok(json!([name, args]))
    }
}

fn caller(surface: Surface) -> Caller {
    Caller {
        owner: Default::default(),
        surface,
        document: 1,
        token: None,
    }
}

#[test]
fn default_start_call_completes_existing_synchronous_handlers() {
    let document = Arc::new(());
    let mut calls = RendererCalls::new(Arc::new(|| {}));
    let handle = calls.begin(Arc::downgrade(&document), 1).unwrap();
    Echo.start_call(
        &caller(Surface::Panel),
        "toolbar.set",
        &json!({"value":1}),
        handle,
    );
    assert_eq!(
        calls.drain(),
        [(1, Ok(json!(["toolbar.set", {"value":1}])))]
    );
}

#[test]
fn unavailable_providers_and_core_routes_stay_unclaimed_and_only_current_panel_calls_reach_echo() {
    let ctx = Context {
        relay: RelayState::new().unwrap(),
        windows: ModuleWindows::default(),
        devices: DeviceArbiter::default(),
        wake: Arc::new(|| {}),
    };
    let missing: &[Register] = &[|_| Ok(None)];
    let modules = ShellModules::register(&ctx, &[(Domain::Surfaces, missing)]).unwrap();
    assert!(!modules.has_call("toolbar.set"));
    assert!(!modules.has_call("clipboard.read"));

    struct Reserved;
    impl Extension for Reserved {
        fn calls(&self) -> &[&'static str] {
            &["clipboard.read"]
        }
    }
    let reserved: &[Register] = &[|_| Ok(Some(Box::new(Reserved)))];
    assert!(ShellModules::register(&ctx, &[(Domain::Surfaces, reserved)]).is_err());

    let echo: &[Register] = &[|_| Ok(Some(Box::new(Echo)))];
    let modules = ShellModules::register(&ctx, &[(Domain::Surfaces, echo)]).unwrap();
    assert!(modules.has_call("toolbar.set"));
    let document = Arc::new(());
    let mut calls = RendererCalls::new(ctx.wake);
    for surface in [Surface::Settings, Surface::Panel] {
        let handle = calls.begin(Arc::downgrade(&document), 1).unwrap();
        modules.start_call(&caller(surface), "toolbar.set", &json!({}), handle);
        let replies = calls.drain();
        assert_eq!(replies.len(), 1);
        assert!(replies[0].1.as_ref().unwrap_err().contains("document"));
    }
}
