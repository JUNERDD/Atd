use super::shell_modules::{Context, Extension, Register};

#[path = "../capture/mod.rs"]
mod capture;
#[path = "../hotkeys/mod.rs"]
mod hotkeys;
#[path = "../island/mod.rs"]
mod island;
#[path = "../recording/mod.rs"]
mod recording;

#[path = "../mini_panel/mod.rs"]
mod mini_panel;
#[path = "../notifications/mod.rs"]
mod notifications;
#[path = "../selection/mod.rs"]
mod selection;
#[path = "../task_activity/mod.rs"]
mod task_activity;
#[path = "../tray/mod.rs"]
mod tray;

fn register_hotkeys(ctx: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    hotkeys::register_with_capture(
        ctx,
        capture::supported(),
        capture::supported() && recording::supported(),
    )
}

pub(super) const REGISTRATIONS: &[Register] = &[
    capture::register,
    island::register,
    island::lightbox::register,
    selection::register,
    task_activity::register,
    mini_panel::register,
    register_hotkeys,
    tray::register,
    notifications::register,
];

use crate::app::module_windows::{capture_delivery::first_paint, overlays::Overlay};

impl crate::app::module_windows::overlays::media::Media {
    pub(crate) fn show_imported(
        self,
        windows: &crate::app::module_windows::ModuleWindows,
        token: ai_win_core::capabilities::surfaces::DocumentToken,
        endpoint: &ai_win_relay::Endpoint,
        file: serde_json::Value,
        attachment: crate::app::module_windows::overlays::media::ResultAttachment,
        keyframes: std::sync::Arc<Vec<tempfile::TempPath>>,
    ) -> Result<first_paint::Receipt<Overlay>, String> {
        island::lightbox::offer(windows, token, endpoint, self, file, attachment, keyframes)
    }
}

impl crate::app::module_windows::ModuleWindows {
    pub(crate) fn capture_desktop_active() -> bool {
        hotkeys::keyboard_handoff::on_input_desktop()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        app::{module_windows::ModuleWindows, platform::Apartment},
        capabilities::shell_modules::{Domain, ShellModules},
    };
    use ai_win_core::capabilities::arbiter::DeviceArbiter;
    use ai_win_relay::RelayState;
    use std::sync::{Arc, Mutex};

    // Registration installs the real providers on an STA without opening a user document or
    // connecting to a service. Serialize because the OS keyboard callback has one process owner.
    static RUN: Mutex<()> = Mutex::new(());

    #[test]
    fn real_registration_does_not_shadow_core_or_require_hardware_or_service() {
        let _lock = RUN.lock().unwrap();
        let _sta = Apartment::open().unwrap();
        let ctx = Context {
            windows: ModuleWindows::default(),
            devices: DeviceArbiter::default(),
            relay: RelayState::new().unwrap(),
            wake: Arc::new(|| {}),
        };
        let shell = ShellModules::register(&ctx, &[(Domain::Surfaces, REGISTRATIONS)]).unwrap();
        for call in [
            "screenshot.capture",
            "screenshot.edit",
            "shortcuts.set",
            "commandProgress.show",
            "statusItems.set",
            "miniPanel.setShown",
        ] {
            assert!(shell.has_call(call), "{call}");
        }
        for builtin in [
            "clipboard.read",
            "clipboard.write",
            "share.text",
            "window.show",
            "window.hide",
        ] {
            assert!(!shell.has_call(builtin), "{builtin}");
        }
        if std::env::var_os("AI_AGENT_DATA_DIR").is_some() {
            assert!(!shell.has_call("notifications.state"));
        }
        assert!(ctx.devices.held().is_empty());
        shell.shutdown();
        assert!(ctx.devices.held().is_empty());
    }
}
