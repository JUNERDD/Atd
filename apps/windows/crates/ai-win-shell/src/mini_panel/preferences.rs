use crate::app::module_windows::overlays::edge::Anchor;
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};

const MAX_BYTES: u64 = 8192;
#[derive(Clone, Copy, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum OpenOn {
    Hover,
    #[default]
    Click,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Preferences {
    pub shown: bool,
    #[serde(rename = "openOn")]
    pub open_on: OpenOn,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Anchor>,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            shown: true,
            open_on: OpenOn::Click,
            anchor: None,
        }
    }
}
impl Preferences {
    pub fn load(path: &Path) -> Self {
        Self::read(path).unwrap_or_default()
    }
    fn read(path: &Path) -> Option<Self> {
        let mut data = Vec::new();
        File::open(path)
            .ok()?
            .take(MAX_BYTES + 1)
            .read_to_end(&mut data)
            .ok()?;
        if data.len() as u64 > MAX_BYTES {
            return None;
        }
        let mut prefs: Self = serde_json::from_slice(&data).ok()?;
        prefs.anchor = prefs.anchor.filter(Anchor::valid);
        Some(prefs)
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let mut tmp =
            tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing settings directory.")?)
                .map_err(|_| "Could not create mini panel preferences.")?;
        serde_json::to_writer(tmp.as_file_mut(), self).map_err(|e| e.to_string())?;
        tmp.flush().map_err(|e| e.to_string())?;
        tmp.persist(path)
            .map_err(|_| "Could not save mini panel preferences.")?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_visibility_and_open_mode_survive_missing_or_invalid_placement() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("mini-panel.json");
        for contents in [
            r#"{"shown":false,"openOn":"hover"}"#,
            r#"{"shown":false,"openOn":"hover","anchor":{"monitor":"test","side":"left","center":10001}}"#,
        ] {
            std::fs::write(&path, contents).unwrap();
            let prefs = Preferences::load(&path);
            assert!(!prefs.shown);
            assert!(prefs.open_on == OpenOn::Hover);
            assert!(prefs.anchor.is_none());
        }
    }
}
