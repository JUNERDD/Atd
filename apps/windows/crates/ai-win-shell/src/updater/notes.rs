use super::policy::version;
use serde::{Deserialize, Serialize};
use std::{
    cell::{Cell, RefCell},
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Serialize, Deserialize)]
struct Record {
    version: String,
    pending: bool,
    shown_at: Option<u64>,
}
pub struct Reminder {
    path: PathBuf,
    record: RefCell<Option<Record>>,
    visible: Cell<bool>,
    installed: &'static str,
}

impl Reminder {
    pub fn new(data: &Path, available: bool, installed: &'static str) -> Self {
        let path = data.join("windows-release-notes.json");
        let mut record = available
            .then(|| File::open(&path).ok())
            .flatten()
            .and_then(|file| serde_json::from_reader::<_, Record>(file.take(4096)).ok())
            .filter(|v| version(&v.version).is_ok());
        let new = available
            && !installed.contains('-')
            && version(installed).is_ok_and(|current| {
                record
                    .as_ref()
                    .is_none_or(|r| version(&r.version).is_ok_and(|v| current > v))
            });
        if new {
            record = Some(Record {
                version: installed.into(),
                pending: true,
                shown_at: None,
            });
        }
        let result = Self {
            path,
            record: RefCell::new(record),
            visible: Cell::new(false),
            installed,
        };
        if new {
            result.save();
        }
        result.expire();
        result
    }
    pub fn pending(&self) -> Option<&'static str> {
        self.record
            .borrow()
            .as_ref()
            .is_some_and(|r| r.pending && r.version == self.installed)
            .then_some(self.installed)
    }
    pub fn visibility(&self, visible: bool) -> bool {
        visible != self.visible.replace(visible) && visible && self.expire()
    }
    pub fn acknowledge(&self, version: &str) {
        if self.pending() != Some(version) {
            return;
        }
        if let Some(r) = self.record.borrow_mut().as_mut()
            && r.shown_at.is_none()
        {
            r.shown_at = unix_time();
        }
        self.save();
    }
    pub fn dismiss(&self, version: &str) -> bool {
        if self.pending() != Some(version) {
            return false;
        }
        if let Some(r) = self.record.borrow_mut().as_mut() {
            r.pending = false;
        }
        self.save();
        true
    }
    fn expire(&self) -> bool {
        let shown = self.record.borrow().as_ref().and_then(|r| r.shown_at);
        if shown
            .zip(unix_time())
            .is_some_and(|(start, now)| now.saturating_sub(start) >= 86400)
        {
            return self.dismiss(self.installed);
        }
        false
    }
    fn save(&self) {
        let save = || -> Result<(), String> {
            let Some(parent) = self.path.parent() else {
                return Err("Missing settings directory.".into());
            };
            let file = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
            serde_json::to_writer(&file, &*self.record.borrow()).map_err(|e| e.to_string())?;
            file.persist(&self.path).map_err(|e| e.to_string())?;
            Ok(())
        };
        if let Err(e) = save() {
            eprintln!("Atd release note reminder: {e}");
        }
    }
}
fn unix_time() -> Option<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reminder_survives_dismissal_downgrade_and_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let v = Reminder::new(dir.path(), true, "1.2.0");
        assert_eq!(v.pending(), Some("1.2.0"));
        assert!(!v.visibility(true));
        v.acknowledge("1.1.0");
        assert!(v.record.borrow().as_ref().unwrap().shown_at.is_none());
        v.acknowledge("1.2.0");
        assert!(v.record.borrow().as_ref().unwrap().shown_at.is_some());
        assert!(v.dismiss("1.2.0"));
        assert_eq!(Reminder::new(dir.path(), true, "1.1.0").pending(), None);
        assert_eq!(
            Reminder::new(dir.path(), true, "1.3.0-rc.1").pending(),
            None
        );
        assert_eq!(
            Reminder::new(dir.path(), true, "1.3.0").pending(),
            Some("1.3.0")
        );
    }
}
