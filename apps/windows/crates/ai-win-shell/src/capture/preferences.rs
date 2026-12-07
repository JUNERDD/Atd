mod job;
mod picker;
mod store;

use super::Capture;
use crate::{app::module_windows::Caller, win32::Surface};
use serde_json::Value;
use std::path::PathBuf;
use store::Kind;

pub(super) use picker::Pending;
pub(super) use store::{Action, Long, Store};

impl crate::app::module_windows::ModuleWindows {
    pub(crate) fn selected_capture_folder(
        &self,
        kind: crate::app::module_windows::overlays::media::Kind,
    ) -> Result<Option<PathBuf>, String> {
        let path = self.capture_preferences()?;
        let store = Store::load(Some(&path));
        Ok(store.selected(if kind.image() {
            Kind::Screenshot
        } else {
            Kind::Recording
        }))
    }
}

impl Capture {
    pub(super) fn load_preferences(&self) {
        if self.preferences_loaded.get() {
            return;
        }
        if let Ok(path) = self.windows.capture_preferences() {
            let store = Store::load(Some(&path));
            self.windows.set_result_style(store.glow, store.markdown);
            self.preferences.replace(store);
            self.preferences_loaded.set(true);
        }
    }
    pub(super) fn preferences_post(
        &self,
        caller: &Caller,
        method: &str,
        args: &Value,
    ) -> Result<(), String> {
        if caller.surface != Surface::Panel || !self.windows.admits(caller) {
            return Err("The panel document expired.".into());
        }
        self.load_preferences();
        let mut next = self.preferences.borrow().clone();
        match method {
            "screenshotPreferences.set" => {
                next.confirm = serde_json::from_value(args.clone())
                    .map_err(|_| "Invalid screenshot preferences.")?
            }
            "resultMarkdown.set" => {
                next.markdown = args["enabled"]
                    .as_bool()
                    .ok_or("Invalid Markdown preference.")?
            }
            "glowEffects.set" => {
                next.glow = args["enabled"]
                    .as_bool()
                    .ok_or("Invalid glow preference.")?
            }
            _ => return Err("Unknown capture preference.".into()),
        }
        next.save(&self.windows.capture_preferences()?)?;
        self.windows.set_result_style(next.glow, next.markdown);
        self.preferences.replace(next);
        Ok(())
    }
}
