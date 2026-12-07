use super::{Computer, coordinator::Work, sharing};
use crate::{
    app::module_windows::Caller,
    capabilities::shell_modules::{
        ComputerModule, Extension, RendererCall, ServiceConnectionChange,
    },
    win32::Surface,
};
use ai_win_core::capabilities::surfaces::{RendererSurface, SurfaceChange, SurfaceEvent};
use ai_win_relay::control_stream::ControlReply;
use serde_json::{Value, json};
use sharing::picker::Picker;
use std::sync::{atomic::Ordering, mpsc};

const COMPUTER_ONLY_CALLS: &[&str] = &[
    "computer.preview.show",
    "computer.acknowledgeUnsettled",
    "computer.setPointerVisible",
];
const COMPUTER_AND_CHROME_CALLS: &[&str] = &[
    "computer.preview.show",
    "computer.acknowledgeUnsettled",
    "computer.setPointerVisible",
    "computer.chrome.disconnect",
    "computer.chrome.refresh",
    "computer.chrome.revealFolder",
    "computer.chrome.openExtensions",
];
const ALL_COMPUTER_CALLS: &[&str] = &[
    "computer.preview.show",
    "computer.acknowledgeUnsettled",
    "computer.setPointerVisible",
    "computer.chrome.disconnect",
    "computer.chrome.refresh",
    "computer.chrome.revealFolder",
    "computer.chrome.openExtensions",
    "computer.prepareBrowser",
    "computer.openProfile",
];

impl Extension for Computer {
    fn computer(&self) -> Option<&dyn ComputerModule> {
        Some(self)
    }

    fn calls(&self) -> &[&'static str] {
        match (&self.chrome_ext, &self.browser_ext) {
            (Some(_), Some(_)) => ALL_COMPUTER_CALLS,
            (Some(_), None) => COMPUTER_AND_CHROME_CALLS,
            _ => COMPUTER_ONLY_CALLS,
        }
    }

    fn call(&self, caller: &Caller, name: &str, args: &Value) -> Result<Value, String> {
        if let Some(chrome) = &self.chrome_ext
            && name.starts_with("computer.chrome.")
        {
            return chrome.call(caller, name, args);
        }
        match name {
            "computer.setPointerVisible" => {
                self.live.lock().map_err(|_| "Monitor unavailable")?.pointer = args["visible"]
                    .as_bool()
                    .ok_or("Invalid pointer visibility")?;
                Ok(json!({}))
            }
            "computer.preview.show" => {
                let task = args["taskId"].as_str().unwrap_or("");
                let eligible = matches!(caller.surface, Surface::Panel)
                    && self.windows.admits(caller)
                    && self.shown.borrow().as_ref().is_some_and(|(token, shown)| {
                        Some(*token) == caller.token && shown == task
                    })
                    && self
                        .windows
                        .owner(RendererSurface::Panel)
                        .is_ok_and(|w| w.visible && w.hwnd == caller.owner);
                Ok(json!({"shown":eligible && self.monitor.show(task,true)}))
            }
            _ => Err("Unknown computer call".into()),
        }
    }

    fn start_call(&self, caller: &Caller, name: &str, args: &Value, reply: RendererCall) {
        if let Some(chrome) = &self.chrome_ext
            && name.starts_with("computer.chrome.")
        {
            chrome.start_call(caller, name, args, reply);
            return;
        }
        if let Some(browser) = &self.browser_ext
            && matches!(name, "computer.prepareBrowser" | "computer.openProfile")
        {
            browser.start_call(caller, name, args, reply);
            return;
        }
        if name != "computer.acknowledgeUnsettled" {
            reply.complete(self.call(caller, name, args));
            return;
        }
        if !matches!(caller.surface, Surface::Settings) || !self.windows.admits(caller) {
            reply.complete(Err(
                "Open Computer settings to acknowledge an unsettled action.".into(),
            ));
            return;
        }
        if let Err(err) = self
            .work
            .try_send(Work::Acknowledge(args["actionIds"].clone(), reply))
        {
            let work = match err {
                mpsc::TrySendError::Full(w) | mpsc::TrySendError::Disconnected(w) => w,
            };
            if let Work::Acknowledge(_, reply) = work {
                reply.complete(Err("The computer host is busy or unavailable.".into()));
            }
        }
    }

    fn service_connection(&self, change: ServiceConnectionChange) {
        if let Some(chrome) = &self.chrome_ext {
            chrome.service_connection(change);
        }
    }

    fn control(&self, frame: &Value, reply: &ControlReply) {
        if let Some(chrome) = &self.chrome_ext {
            chrome.control(frame, reply);
        }
    }

    fn shown_task(&self, caller: &Caller, task: Option<&str>) {
        if let Some(chrome) = &self.chrome_ext {
            chrome.shown_task(caller, task);
        }
        if matches!(caller.surface, Surface::Panel) {
            self.shown
                .replace(caller.token.zip(task.map(str::to_owned)));
        }
    }

    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface == RendererSurface::Panel
            && matches!(
                event.change,
                SurfaceChange::Closed | SurfaceChange::Invalidated(_)
            )
        {
            self.shown.take();
            self.serial.fetch_add(1, Ordering::AcqRel);
        }
    }

    fn tick(&self) {
        if let Some(chrome) = &self.chrome_ext {
            chrome.tick();
        }
        if let Some(rx) = self.picks.borrow().as_ref()
            && let Ok(selection) = rx.try_recv()
            && self.picker.borrow().is_none()
            && let Ok(w) = self.windows.owner(RendererSurface::Panel)
            && w.visible
        {
            self.picker.replace(Picker::start(w.hwnd, selection));
        }
        if self.picker.borrow().as_ref().is_some_and(Picker::tick) {
            self.picker.take();
        }
        self.monitor.update();
        let chrome = self.handles.chrome.state();
        let managed = self
            .handles
            .browser
            .as_ref()
            .and_then(|o| o.profile())
            .is_some();
        let state = {
            let Ok(b) = self.live.lock() else { return };
            json!({"host":if b.locked{"locked"}else if b.generation>0 && self.connected.get(){"ready"}else{"unavailable"},
                "pointerVisible":b.pointer,"typing":false,"typingAnimation":false,"previews":b.sources,
                "engines":[{"engine":"atd","state":if b.native_ready{"unqualified"}else{"unavailable"},"detail":if b.native_ready{"Attended windows only."}else{"The verified computer driver or Windows accessibility is unavailable."}},
                    {"engine":"playwright","state":if managed{"unqualified"}else{"unavailable"},"detail":if managed{"Attended managed browser."}else{"The browser worker or its managed browser is unavailable."}}],
                "unsettled":{"count":b.open_actions.len(),"actionIds":b.open_actions.iter().take(50).collect::<Vec<_>>()},"captureConsent":null,
                "postEventAccess":b.native_ready && sharing::desktop::interactive(),"chrome":chrome})
        };
        if *self.last.borrow() == state {
            return;
        }
        let panel =
            self.windows
                .publish_state(RendererSurface::Panel, "computer.state", state.clone());
        let settings =
            self.windows
                .publish_state(RendererSurface::Settings, "computer.state", state.clone());
        if panel.is_ok() && settings.is_ok() {
            self.last.replace(state);
        }
    }

    fn shutdown(&self) {
        self.closed.store(true, Ordering::Release);
        self.picker.take();
        self.picks.take();
        if let Some(thread) = self.thread.take() {
            // The worker may be dismissing a modal selector owned by the STA. Service synchronous
            // window messages so its owner can be re-enabled before the worker returns.
            use windows::Win32::UI::WindowsAndMessaging::*;
            while !thread.is_finished() {
                // SAFETY: dispatch sent messages on this STA. Posted shell work stays in its queue.
                unsafe {
                    MsgWaitForMultipleObjectsEx(None, 20, QS_SENDMESSAGE, MWMO_INPUTAVAILABLE);
                    let _ = PeekMessageW(&mut MSG::default(), None, WM_NULL, WM_NULL, PM_NOREMOVE);
                }
            }
            let _ = thread.join();
        }
        if let Some(browser) = &self.browser_ext {
            browser.shutdown();
        }
        if let Some(chrome) = &self.chrome_ext {
            chrome.shutdown();
        }
    }
}
