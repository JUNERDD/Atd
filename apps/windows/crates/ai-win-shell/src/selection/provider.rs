use super::{Failure, PROVIDER, Selection, target};
use crate::{
    app::module_windows::Caller,
    capabilities::shell_modules::{Extension, Invocation, RendererCall},
};
use ai_win_core::capabilities::surfaces::{
    RendererSurface::{Panel, Settings},
    SurfaceChange, SurfaceEvent,
};
use serde_json::{Value, json};
use std::{rc::Weak, sync::atomic::Ordering};
use windows::Win32::Foundation::HWND;

impl Extension for Selection {
    fn calls(&self) -> &[&'static str] {
        &["capture", "text.write", "text.writeFocused", "toolbar.set"]
    }

    fn operations(&self) -> &[&'static str] {
        &["selection.read"]
    }

    fn call(&self, caller: &Caller, method: &str, args: &Value) -> Result<Value, String> {
        if method == "toolbar.set" {
            return self.0.toolbar.replace(caller, args);
        }
        if method != "capture"
            || args["source"] != "selection"
            || caller.token.is_none_or(|token| token.surface() != Panel)
        {
            return Err("Selection capture belongs to the task panel.".into());
        }
        Ok(self.0.capture(caller))
    }

    fn start_call(&self, caller: &Caller, name: &str, args: &Value, reply: RendererCall) {
        if matches!(name, "text.write" | "text.writeFocused") {
            self.0.start_write(caller, name, args, reply);
        } else {
            reply.complete(self.call(caller, name, args));
        }
    }

    fn operation(
        &self,
        owner: HWND,
        method: &str,
        input: &Value,
        consumer: &Value,
        invocation: &Invocation,
    ) -> Result<Value, String> {
        if method != "selection.read" || !input.as_object().is_some_and(|obj| obj.is_empty()) {
            return Err("Invalid selection request.".into());
        }
        self.0
            .live_read(owner, consumer, invocation)
            .map(|text| json!({"text":text}))
            .map_err(Failure::message)
    }

    fn tick(&self) {
        self.0.tick();
        self.0.toolbar.tick(&self.0);
        self.0.finish_write();
        self.0.show_offer();
        let trusted = target::desktop_ready() && self.0.toolbar.ready();
        for surface in [Panel, Settings] {
            let _ = self.0.windows.publish_state(
                surface,
                "accessibility.trust",
                json!({"trusted":trusted}),
            );
        }
    }

    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface != Panel {
            return;
        }
        match event.change {
            SurfaceChange::Invalidated(panel) => {
                self.0.clear(panel);
                self.0.toolbar.dismiss(true);
            }
            SurfaceChange::Visibility(false) | SurfaceChange::Closed => {
                self.0.awaiting.borrow_mut().take();
                self.0.stash.borrow_mut().take();
                self.0.offer.borrow_mut().take();
                self.0.abandon_write(None);
                self.0
                    .toolbar
                    .dismiss(matches!(event.change, SurfaceChange::Closed));
            }
            _ => {}
        }
    }

    fn shutdown(&self) {
        self.0.worker.close();
        self.0.toolbar.dismiss(true);
        self.0.write_lifecycle.store(false, Ordering::Release);
        self.0.abandon_write(None);
        self.0.offer.borrow_mut().take();
        self.0.awaiting.borrow_mut().take();
        self.0.stash.borrow_mut().take();
        PROVIDER.with(|provider| provider.replace(Weak::new()));
    }
}
