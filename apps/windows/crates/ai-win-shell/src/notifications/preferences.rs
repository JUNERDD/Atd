use super::{
    Notifications, PANEL,
    model::{Finished, Preferences},
};
use ai_win_core::bridge::generated::native::NotificationsSetParams;
use serde_json::{Value, json};
use windows::{
    Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    core::{PCWSTR, w},
};

impl Notifications {
    pub(super) fn preferences(&self) -> Preferences {
        self.store
            .borrow()
            .as_ref()
            .map_or_else(Preferences::default, |store| store.state.prefs)
    }

    pub(super) fn state(&self) -> Value {
        json!({"preferences":self.preferences(), "permission": self.permission()})
    }

    pub(super) fn set(&self, params: &Value) -> Result<Value, String> {
        let changes: NotificationsSetParams = serde_json::from_value(params.clone())
            .map_err(|_| "Invalid notification preferences.")?;
        use ai_win_core::bridge::generated::native::NotificationsSetParamsFinished as Mode;
        let old = self.preferences();
        let prefs = Preferences {
            attention: changes.attention.unwrap_or(old.attention),
            sound: changes.sound.unwrap_or(old.sound),
            previews: changes.previews.unwrap_or(old.previews),
            finished: changes
                .finished
                .map_or(old.finished, |finished| match finished {
                    Mode::Always => Finished::Always,
                    Mode::Never => Finished::Never,
                    Mode::WhenAway => Finished::WhenAway,
                }),
        };
        let mut store = self.store.borrow_mut();
        let store = store
            .as_mut()
            .ok_or("The Windows notification store is unavailable.")?;
        if (old.previews && !prefs.previews)
            || (old.attention && !prefs.attention)
            || (old.finished != Finished::Never && prefs.finished == Finished::Never)
        {
            self.cancel_activations();
            store.forget(|_| true)?;
            if let Some(runtime) = self.runtime.borrow().as_ref() {
                let _ = runtime.center.clear();
            }
        }
        store.options(prefs)?;
        Ok(json!({"preferences":prefs, "permission": self.permission()}))
    }

    pub(super) fn permission(&self) -> &'static str {
        if self
            .runtime
            .borrow()
            .as_ref()
            .is_some_and(|runtime| runtime.center.allowed())
        {
            "allowed"
        } else {
            "denied"
        }
    }

    pub(super) fn settings(&self) -> Result<Value, String> {
        let owner = self.windows.owner(PANEL)?.hwnd;
        // SAFETY: The fixed URI opens Windows' notification settings, owned by the caller's STA.
        let result = unsafe {
            ShellExecuteW(
                Some(owner),
                w!("open"),
                w!("ms-settings:notifications"),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if result.0 as isize <= 32 {
            return Err("Windows notification settings could not be opened.".into());
        }
        Ok(json!({}))
    }
}
