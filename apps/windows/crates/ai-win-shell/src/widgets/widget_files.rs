use ai_win_core::bridge::generated::widgets::{
    WidgetCatalogAppAppId, WidgetDeclId, WidgetFamily, WidgetSnapshot, WidgetSync,
};
use serde::{Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

pub const MAX_SYNC_BYTES: u64 = 32 * 1024 * 1024;
const GENERATION: &str = "current";

#[derive(Clone, Debug)]
pub struct WidgetFiles {
    root: PathBuf,
}

impl WidgetFiles {
    pub fn new(root: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&root)?;
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn current(&self) -> io::Result<Generation> {
        let name: String = read_json(&self.root.join(GENERATION), 128)?;
        if !valid_generation(&name) {
            return Err(io::Error::other("Invalid widget cache generation"));
        }
        Ok(Generation(self.root.join(name)))
    }

    pub fn replace(
        &self,
        sync: &WidgetSync,
        app_list: &serde_json::Value,
        copy_assets: impl FnOnce(&Generation) -> io::Result<()>,
    ) -> io::Result<Generation> {
        let staged = tempfile::Builder::new()
            .prefix("snapshot-")
            .rand_bytes(16)
            .tempdir_in(&self.root)?;
        let dir = Generation(staged.path().to_owned());
        write_json(&dir.0.join("sync.json"), sync)?;
        write_json(&dir.0.join("apps.json"), app_list)?;
        write_json(&dir.0.join("catalog.json"), &sync.catalog)?;
        write_json(&dir.0.join("launcher.json"), &sync.launcher)?;
        for folder in ["snapshots", "images", "icons"] {
            fs::create_dir(dir.0.join(folder))?;
        }
        for (key, snapshot) in &sync.snapshots.0 {
            let (app, widget, family) = snapshot_key(key)
                .ok_or_else(|| io::Error::other("Invalid widget snapshot filename"))?;
            write_json(
                &dir.0
                    .join("snapshots")
                    .join(format!("{app}.{widget}.{family}.json")),
                snapshot,
            )?;
        }
        copy_assets(&dir)?;
        let name = dir
            .0
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| valid_generation(name))
            .ok_or_else(|| io::Error::other("Invalid generation name"))?;
        write_json(&self.root.join(GENERATION), name)?;
        let retained = staged.keep();
        // A reader from the preceding shell turn may still own the previous generation.
        for entry in fs::read_dir(&self.root).into_iter().flatten().flatten() {
            if entry.path() != retained
                && entry.file_name().to_str().is_some_and(valid_generation)
                && entry
                    .metadata()
                    .ok()
                    .and_then(|meta| meta.modified().ok())
                    .and_then(|at| at.elapsed().ok())
                    .is_some_and(|age| age.as_secs() > 600)
            {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
        Ok(dir)
    }
}

#[derive(Clone, Debug)]
pub struct Generation(PathBuf);

impl Generation {
    pub fn load(&self) -> io::Result<(WidgetSync, serde_json::Value)> {
        Ok((
            read_json(&self.0.join("sync.json"), MAX_SYNC_BYTES)?,
            read_json(&self.0.join("apps.json"), MAX_SYNC_BYTES)?,
        ))
    }

    pub fn image(&self, app: &str, source: &str) -> PathBuf {
        let key = Sha256::digest(format!("{app}/{source}").as_bytes());
        self.0.join("images").join(format!("{key:x}"))
    }

    pub fn icon(&self, app: &WidgetCatalogAppAppId) -> PathBuf {
        self.0.join("icons").join(format!("{}.svg", app.0))
    }
}

fn valid_generation(value: &str) -> bool {
    value.strip_prefix("snapshot-").is_some_and(|tail| {
        tail.len() == 16 && tail.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

fn snapshot_key(key: &str) -> Option<(&str, &str, &str)> {
    let [app, widget, family]: [&str; 3] = key.split('/').collect::<Vec<_>>().try_into().ok()?;
    WidgetCatalogAppAppId::try_from(app.to_owned()).ok()?;
    WidgetDeclId::try_from(widget.to_owned()).ok()?;
    matches!(family, "systemSmall" | "systemMedium" | "systemLarge")
        .then_some((app, widget, family))
}

pub fn family_key(family: WidgetFamily) -> &'static str {
    match family {
        WidgetFamily::SystemSmall => "systemSmall",
        WidgetFamily::SystemMedium => "systemMedium",
        WidgetFamily::SystemLarge => "systemLarge",
    }
}

pub fn find_snapshot<'a>(
    sync: &'a WidgetSync,
    app: &str,
    widget: &str,
    family: WidgetFamily,
) -> Option<&'a WidgetSnapshot> {
    sync.snapshots
        .0
        .get(&format!("{app}/{widget}/{}", family_key(family)))
}

fn dated_entries(
    snapshot: &WidgetSnapshot,
) -> impl Iterator<
    Item = (
        time::OffsetDateTime,
        &ai_win_core::bridge::generated::widgets::WidgetEntry,
    ),
> {
    use time::{OffsetDateTime, format_description::well_known::Rfc3339};
    snapshot.timeline.entries.0.iter().filter_map(|entry| {
        OffsetDateTime::parse(&entry.date.0, &Rfc3339)
            .ok()
            .map(|time| (time, entry))
    })
}

pub fn timeline_entry(
    snapshot: &WidgetSnapshot,
) -> Option<&ai_win_core::bridge::generated::widgets::WidgetEntry> {
    timeline_entry_at(snapshot, time::OffsetDateTime::now_utc())
}

fn timeline_entry_at(
    snapshot: &WidgetSnapshot,
    now: time::OffsetDateTime,
) -> Option<&ai_win_core::bridge::generated::widgets::WidgetEntry> {
    dated_entries(snapshot)
        .filter(|(time, _)| *time <= now)
        .max_by_key(|(time, _)| *time)
        .or_else(|| dated_entries(snapshot).min_by_key(|(time, _)| *time))
        .map(|(_, entry)| entry)
}

pub fn timeline_boundary(
    snapshot: &WidgetSnapshot,
    now: time::OffsetDateTime,
) -> Option<time::OffsetDateTime> {
    dated_entries(snapshot)
        .map(|(time, _)| time)
        .filter(|time| *time > now)
        .min()
}

pub fn read_json<T: DeserializeOwned>(file: &Path, limit: u64) -> io::Result<T> {
    serde_json::from_slice(&read_bytes(file, limit)?).map_err(io::Error::other)
}

pub fn read_bytes(file: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let file = File::open(file)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > limit {
        return Err(io::Error::other("Invalid widget cache file"));
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::other("Widget cache file exceeds its limit"));
    }
    Ok(bytes)
}

pub fn write_json<T: Serialize + ?Sized>(path: &Path, value: &T) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing widget cache directory"))?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(&mut file, value).map_err(io::Error::other)?;
    file.flush()?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn future_only_timeline_uses_first_scheduled_widget_entry() {
        let snapshot = serde_json::from_value(serde_json::json!({
          "generatedAt":"2026-12-07T00:00:00Z", "timeline":{"entries":[
              {"date":"2099-01-01T00:00:00Z","route":"/first","view":{"type":"text","text":"First"}},
              {"date":"2099-01-01T00:10:00Z","route":"/later","view":{"type":"text","text":"Later"}}
          ]}
        })).unwrap();
        assert_eq!(
            timeline_entry(&snapshot).unwrap().route.as_ref().unwrap().0,
            "/first"
        );
    }

    #[test]
    fn timeline_boundary_advances_a_snapshot_between_periodic_renders() {
        use time::format_description::well_known::Rfc3339;
        let snapshot = serde_json::from_value(serde_json::json!({
          "generatedAt":"2026-12-07T00:00:00Z", "timeline":{"entries":[
              {"date":"2026-12-07T00:00:00Z","route":"/first","view":{"type":"text","text":"First"}},
              {"date":"2026-12-07T00:00:01Z","route":"/next","view":{"type":"text","text":"Next"}}
          ]}
        })).unwrap();
        let now = time::OffsetDateTime::parse("2026-12-07T00:00:00Z", &Rfc3339).unwrap();
        let boundary = timeline_boundary(&snapshot, now).unwrap();
        assert_eq!(boundary - now, time::Duration::seconds(1));
        assert_eq!(
            timeline_entry_at(&snapshot, now)
                .unwrap()
                .route
                .as_ref()
                .unwrap()
                .0,
            "/first"
        );
        assert_eq!(
            timeline_entry_at(&snapshot, boundary)
                .unwrap()
                .route
                .as_ref()
                .unwrap()
                .0,
            "/next"
        );
        assert_eq!(timeline_boundary(&snapshot, boundary), None);
    }

    #[test]
    fn publication_switches_all_files_and_a_failed_generation_keeps_the_previous_one() {
        let directory = tempfile::tempdir().unwrap();
        let files = WidgetFiles::new(directory.path().to_owned()).unwrap();
        let empty = serde_json::from_str(r#"{"catalog":[],"launcher":[],"snapshots":{}}"#).unwrap();
        let original = serde_json::json!({"apps":[{"id":"fixture"}]});
        let one = files.replace(&empty, &original, |_| Ok(())).unwrap();
        assert!(
            files
                .replace(&empty, &serde_json::json!({}), |_| Err(io::Error::other(
                    "fixture"
                )))
                .is_err()
        );
        assert_eq!(files.current().unwrap().0, one.0);
        assert_eq!(files.current().unwrap().load().unwrap().1, original);
        assert!(snapshot_key("app-0123456789/today/systemSmall").is_some());
        assert!(snapshot_key("app-0123456789/../systemSmall").is_none());
        assert_eq!(files.root(), directory.path());
        assert_eq!(family_key(WidgetFamily::SystemLarge), "systemLarge");
        assert!(
            find_snapshot(&empty, "app-0123456789", "today", WidgetFamily::SystemSmall).is_none()
        );
        let icon = one.icon(&WidgetCatalogAppAppId("app-0123456789".into()));
        assert_eq!(icon.file_name().unwrap(), "app-0123456789.svg");
        assert!(
            one.image("app-0123456789", "test.png")
                .starts_with(one.0.join("images"))
        );
    }
}
