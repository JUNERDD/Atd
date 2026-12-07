use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    #[default]
    AttachAndCopy,
    Attach,
    Copy,
}
#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Long {
    #[default]
    Card,
    Copy,
    Save,
}
#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Preferences {
    pub confirm_action: Action,
    confirm_in_composer: bool,
    pub long_screenshot_confirm_action: Long,
}
impl Preferences {
    pub(crate) fn normal(self, from_composer: bool, capture: bool) -> Action {
        if !capture || from_composer && !self.confirm_in_composer {
            Action::Attach
        } else {
            self.confirm_action
        }
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Folders {
    current: Option<PathBuf>,
    folders: Vec<PathBuf>,
}
impl Folders {
    fn response(&self) -> Value {
        let folders: Vec<_> = self
            .folders
            .iter()
            .filter_map(|path| {
                let text = path.to_str()?;
                let name = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or(text);
                Some(json!({"name": name, "path": text, "displayPath": text}))
            })
            .collect();
        json!({"current":self.current,"folders":folders})
    }
    fn remember(&mut self, path: PathBuf) {
        self.folders.retain(|p| p != &path);
        self.folders.insert(0, path.clone());
        self.folders.truncate(8);
        self.current = Some(path);
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Store {
    #[serde(default = "enabled")]
    pub(crate) glow: bool,
    #[serde(default = "enabled")]
    pub(crate) markdown: bool,
    pub confirm: Preferences,
    screenshot: Folders,
    recording: Folders,
}

fn enabled() -> bool {
    true
}
impl Default for Store {
    fn default() -> Self {
        Self {
            glow: true,
            markdown: true,
            confirm: Preferences::default(),
            screenshot: Folders::default(),
            recording: Folders::default(),
        }
    }
}
impl Store {
    pub(crate) fn load(path: Option<&Path>) -> Self {
        let read = || {
            let mut data = Vec::new();
            std::fs::File::open(path?)
                .ok()?
                .take(128 * 1024 + 1)
                .read_to_end(&mut data)
                .ok()?;
            (data.len() <= 128 * 1024)
                .then(|| serde_json::from_slice(&data).ok())
                .flatten()
        };
        read().unwrap_or_default()
    }
    pub(crate) fn screenshot_folder(&self) -> Option<PathBuf> {
        self.screenshot.current.clone()
    }
    pub(crate) fn save(&self, path: &Path) -> Result<(), String> {
        self.save_if(path, || true)
    }

    fn save_if(&self, path: &Path, active: impl Fn() -> bool) -> Result<(), String> {
        let mut file =
            tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid preference directory.")?)
                .map_err(|e| e.to_string())?;
        serde_json::to_writer(file.as_file_mut(), self).map_err(|e| e.to_string())?;
        if !active() {
            return Err(EXPIRED.into());
        }
        file.persist(path).map_err(|e| e.to_string())?;
        Ok(())
    }
}

pub(crate) const EXPIRED: &str = "The save-location document expired.";

#[derive(Clone, Copy)]
pub(crate) enum Kind {
    Screenshot,
    Recording,
}

pub(crate) enum Update {
    Keep,
    Clear,
    Set(PathBuf),
    Remember(PathBuf),
}

impl Store {
    fn folders(&self, kind: Kind) -> &Folders {
        match kind {
            Kind::Screenshot => &self.screenshot,
            Kind::Recording => &self.recording,
        }
    }

    pub(crate) fn selected(&self, kind: Kind) -> Option<PathBuf> {
        self.folders(kind).current.clone()
    }

    pub(crate) fn remembered(&self, kind: Kind, text: &str) -> Option<PathBuf> {
        self.folders(kind)
            .folders
            .iter()
            .find(|path| path.to_str() == Some(text))
            .cloned()
    }

    pub(crate) fn location(&self, kind: Kind) -> Value {
        self.folders(kind).response()
    }

    /// Commit against the most recent preferences and recheck the original call just
    /// before replacing the stored file. Cancellation never rewrites the store.
    pub(crate) fn update_location(
        &self,
        kind: Kind,
        update: Update,
        path: &Path,
        active: impl Fn() -> bool,
    ) -> Result<(Value, Option<Self>), String> {
        if !active() {
            return Err(EXPIRED.into());
        }
        if matches!(update, Update::Keep) {
            return Ok((self.location(kind), None));
        }
        let mut next = self.clone();
        let folders = match kind {
            Kind::Screenshot => &mut next.screenshot,
            Kind::Recording => &mut next.recording,
        };
        match update {
            Update::Keep => unreachable!("handled above"),
            Update::Clear => folders.current = None,
            Update::Set(path) => {
                if !folders.folders.contains(&path) {
                    return Err("Choose a previously selected folder.".into());
                }
                folders.current = Some(path);
            }
            Update::Remember(path) => folders.remember(path),
        }
        let response = folders.response();
        next.save_if(path, active)?;
        Ok((response, Some(next)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn composer_command_and_shortcut_have_distinct_confirmation_policy() {
        let p: Preferences = serde_json::from_value(json!({
            "confirmAction": "copy",
            "confirmInComposer": false,
            "longScreenshotConfirmAction": "save"
        }))
        .unwrap();
        assert_eq!(p.normal(true, true), Action::Attach);
        assert_eq!(p.normal(false, true), Action::Copy);
        assert_eq!(p.normal(false, false), Action::Attach);
        assert_eq!(
            Preferences {
                confirm_in_composer: true,
                ..p
            }
            .normal(true, true),
            Action::Copy
        );
        assert_eq!(p.long_screenshot_confirm_action, Long::Save);
    }
}

#[cfg(test)]
mod location_tests {
    use super::*;

    #[test]
    fn confirming_a_location_persists_and_cancel_keeps_the_file_and_previous_selection() {
        let temp = tempfile::tempdir().unwrap();
        let prefs = temp.path().join("preferences.json");
        let first = temp.path().join("selected");
        let second = temp.path().join("other");
        std::fs::create_dir(&first).unwrap();
        std::fs::create_dir(&second).unwrap();
        let before = Store::default();
        let (_, confirmed) = before
            .update_location(
                Kind::Recording,
                Update::Remember(first.clone()),
                &prefs,
                || true,
            )
            .unwrap();
        let confirmed = confirmed.unwrap();
        let saved = first.join("recording.mp4");
        std::fs::write(&saved, b"synthetic recording").unwrap();
        assert_eq!(std::fs::read(saved).unwrap(), b"synthetic recording");
        let store_contents = std::fs::read(&prefs).unwrap();

        let (reply, update) = confirmed
            .update_location(Kind::Recording, Update::Keep, &prefs, || true)
            .unwrap();
        assert_eq!(reply["current"], first.to_str().unwrap());
        assert!(update.is_none());
        assert_eq!(std::fs::read(&prefs).unwrap(), store_contents);
        assert_eq!(
            Store::load(Some(&prefs)).selected(Kind::Recording),
            Some(first.clone())
        );

        assert!(
            confirmed
                .update_location(Kind::Recording, Update::Set(second), &prefs, || true)
                .is_err()
        );
        let (_, cleared) = confirmed
            .update_location(Kind::Recording, Update::Clear, &prefs, || true)
            .unwrap();
        let cleared = cleared.unwrap();
        assert!(cleared.selected(Kind::Recording).is_none());
        assert_eq!(
            cleared.remembered(Kind::Recording, first.to_str().unwrap()),
            Some(first)
        );
        assert!(cleared.selected(Kind::Screenshot).is_none());
    }

    #[test]
    fn authority_revoked_after_staging_cannot_persist_the_new_location() {
        let temp = tempfile::tempdir().unwrap();
        let preferences = temp.path().join("preferences.json");
        let checks = std::cell::Cell::new(0);
        let result = Store::default().update_location(
            Kind::Screenshot,
            Update::Remember(temp.path().join("late")),
            &preferences,
            || {
                checks.set(checks.get() + 1);
                checks.get() == 1
            },
        );
        assert!(matches!(result, Err(error) if error == EXPIRED));
        assert!(!preferences.exists());
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
    }
}
