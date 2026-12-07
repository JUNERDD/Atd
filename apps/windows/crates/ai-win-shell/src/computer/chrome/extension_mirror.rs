use serde_json::{Value, json};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    thread,
    time::Duration,
};
use windows::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
};

#[path = "extension_inventory.rs"]
mod inventory;

use super::{manifest::local_app_data, native_host::hello};

const STAMP: &str = "build.json";
const MANIFEST: &str = "manifest.json";

#[derive(Default, Debug)]
pub struct Folder {
    status: &'static str,
    path: Option<PathBuf>,
    pub build: Option<String>,
}

impl Folder {
    pub fn state(&self) -> Value {
        if let Some(path) = &self.path {
            json!({"status":"installed","path":path})
        } else {
            json!({"status":if self.status.is_empty() {"preparing"} else {self.status}})
        }
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }
}

pub fn prepare() -> Folder {
    let ordinary = |status| Folder {
        status,
        ..Default::default()
    };
    if cfg!(debug_assertions) {
        let path = std::env::var_os("AI_CHROME_EXTENSION_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .ancestors()
                    .nth(3)
                    .unwrap_or_else(|| Path::new(""))
                    .join("chrome-extension")
                    .join("dist")
                    .join("dev")
            });
        return if inventory::bundle_stamp(&path).is_ok() {
            Folder {
                path: Some(path),
                ..Default::default()
            }
        } else {
            ordinary("unbundled")
        };
    }
    let Ok(executable) = std::env::current_exe() else {
        return ordinary("failed");
    };
    let source = executable
        .with_file_name("resources")
        .join("chrome-extension");
    let Some(pin) = option_env!("ATD_WINDOWS_CHROME_TREE_SHA256").filter(|pin| {
        pin.len() == 64
            && pin
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }) else {
        return ordinary("unbundled");
    };
    let Some(local) = local_app_data() else {
        return ordinary("failed");
    };
    let destination = local.join(hello::APP_ID).join("Atd for Chrome");
    let Ok(build) = install(&source, &destination, pin) else {
        return ordinary("failed");
    };
    Folder {
        path: Some(destination),
        build: Some(build),
        ..Default::default()
    }
}

fn safe(metadata: &fs::Metadata) -> io::Result<()> {
    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "unexpected extension reparse point",
        ));
    }
    Ok(())
}

fn lock(parent: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(parent.join(".atd-chrome-layout.lock"))?;
    let metadata = file.metadata()?;
    safe(&metadata)?;
    if !metadata.is_file() {
        return Err(inventory::invalid());
    }
    Ok(file)
}

fn install(source: &Path, destination: &Path, pin: &str) -> io::Result<String> {
    let parent = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    inventory::directory(parent)?;
    let _lock = lock(parent)?;
    let staging = parent.join(".atd-chrome-next");
    let previous = parent.join(".atd-chrome-previous");
    let displaced = parent.join(".atd-chrome-displaced");
    remove_if_present(&staging)?;

    // A completed rename or an interrupted rollback can leave either name holding
    // this release. Verify the whole tree before discarding the other copy.
    if let Some(bundle) = verified(destination, pin) {
        let _ = remove_if_present(&previous);
        let _ = remove_if_present(&displaced);
        return Ok(bundle.build);
    }
    if let Some(bundle) = verified(&previous, pin) {
        promote(&previous, destination, &staging)?;
        let _ = remove_if_present(&staging);
        let _ = remove_if_present(&displaced);
        return Ok(bundle.build);
    }

    let bundle = inventory::read_tree(source)?;
    if bundle.digest != pin {
        return Err(inventory::invalid());
    }
    let prepare = || {
        inventory::copy_tree(source, &staging, &bundle.paths)?;
        if inventory::read_tree(&staging)?.digest != pin {
            return Err(inventory::invalid());
        }
        // Preserve a backup from a previous release until this promotion succeeds.
        let rollback = if exists(&previous)? {
            remove_if_present(&displaced)?;
            &displaced
        } else {
            &previous
        };
        promote(&staging, destination, rollback)
    };
    if let Err(error) = prepare() {
        let _ = remove_if_present(&staging);
        return Err(error);
    }
    let _ = remove_if_present(&previous);
    let _ = remove_if_present(&displaced);
    Ok(bundle.build)
}

fn verified(path: &Path, pin: &str) -> Option<inventory::Inventory> {
    inventory::read_tree(path)
        .ok()
        .filter(|tree| tree.digest == pin)
}

fn promote(staging: &Path, destination: &Path, previous: &Path) -> io::Result<()> {
    let old = exists(destination)?;
    if old {
        rename_tree(destination, previous)?;
    }
    if let Err(error) = rename_tree(staging, destination) {
        if old {
            rename_tree(previous, destination)?;
        }
        return Err(error);
    }
    Ok(())
}

fn exists(path: &Path) -> io::Result<bool> {
    match inventory::directory(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    if exists(path)? {
        fs::remove_dir_all(path)?;
    }
    Ok(())
}

fn rename_tree(from: &Path, to: &Path) -> io::Result<()> {
    inventory::directory(from)?;
    for attempt in 0..5 {
        match fs::rename(from, to) {
            Err(error) if attempt < 4 && matches!(error.raw_os_error(), Some(5 | 32 | 33)) => {
                thread::sleep(Duration::from_millis(20 * (attempt + 1)));
            }
            result => return result,
        }
    }
    unreachable!()
}

pub fn replace_file(path: &Path, data: &[u8]) -> io::Result<()> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    safe(&fs::symlink_metadata(parent)?)?;
    match fs::symlink_metadata(path) {
        Ok(metadata) => safe(&metadata)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e),
    }
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(data)?;
    temp.as_file().sync_all()?;
    for attempt in 0..5 {
        match temp.persist(path) {
            Ok(_) => return Ok(()),
            Err(error)
                if attempt < 4 && matches!(error.error.raw_os_error(), Some(5 | 32 | 33)) =>
            {
                temp = error.file;
                thread::sleep(Duration::from_millis(20 * (attempt + 1)));
            }
            Err(error) => return Err(error.error),
        }
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle(path: &Path, build: &str) -> String {
        fs::create_dir(path).unwrap();
        fs::write(path.join(MANIFEST), r#"{"manifest_version":3}"#).unwrap();
        fs::write(path.join(STAMP), json!({"build":build}).to_string()).unwrap();
        fs::write(path.join(format!("{build}.js")), build).unwrap();
        fs::write(path.join("loader.js"), build).unwrap();
        inventory::read_tree(path).unwrap().digest
    }

    #[test]
    fn publishes_complete_tree_at_stable_path_without_leaving_old_assets() {
        let data = tempfile::tempdir().unwrap();
        let first = data.path().join("release-one");
        let next = data.path().join("release-two");
        let loaded = data.path().join("loaded");
        let first_pin = bundle(&first, "one");
        assert_eq!(install(&first, &loaded, &first_pin).unwrap(), "one");
        let next_pin = bundle(&next, "two");
        assert_eq!(install(&next, &loaded, &next_pin).unwrap(), "two");
        assert_eq!(inventory::read_tree(&loaded).unwrap().digest, next_pin);
        assert_eq!(fs::read_to_string(loaded.join("loader.js")).unwrap(), "two");
        assert!(!loaded.join("one.js").exists());
    }

    #[test]
    fn failed_commit_and_interrupted_install_recover_the_old_tree() {
        let data = tempfile::tempdir().unwrap();
        let loaded = data.path().join("loaded");
        let previous = data.path().join(".atd-chrome-previous");
        let staging = data.path().join(".atd-chrome-next");
        let old_pin = bundle(&loaded, "old");
        assert!(promote(&staging, &loaded, &previous).is_err());
        assert_eq!(inventory::read_tree(&loaded).unwrap().digest, old_pin);
        fs::rename(&loaded, &previous).unwrap();
        fs::create_dir(&staging).unwrap();
        fs::write(staging.join("partial.js"), "incomplete").unwrap();
        assert_eq!(
            install(&data.path().join("missing"), &loaded, &old_pin).unwrap(),
            "old"
        );
        assert_eq!(inventory::read_tree(&loaded).unwrap().digest, old_pin);
        assert!(!staging.exists());
        assert!(!previous.exists());
    }

    #[test]
    fn damaged_destination_cannot_discard_the_only_complete_backup() {
        let data = tempfile::tempdir().unwrap();
        let source = data.path().join("new");
        let loaded = data.path().join("loaded");
        let previous = data.path().join(".atd-chrome-previous");
        let missing = data.path().join("missing");
        let new_pin = bundle(&source, "new");
        let old_pin = bundle(&previous, "old");
        bundle(&loaded, "corrupt");

        assert!(install(&missing, &loaded, &new_pin).is_err());
        assert_eq!(inventory::read_tree(&previous).unwrap().digest, old_pin);
        assert_eq!(install(&missing, &loaded, &old_pin).unwrap(), "old");
        assert_eq!(inventory::read_tree(&loaded).unwrap().digest, old_pin);
        fs::rename(&loaded, &previous).unwrap();
        bundle(&loaded, "partial");
        assert_eq!(install(&source, &loaded, &new_pin).unwrap(), "new");
        assert_eq!(inventory::read_tree(&loaded).unwrap().digest, new_pin);
        assert!(!previous.exists());
    }

    #[test]
    fn matching_stamp_cannot_cover_modified_or_extra_assets() {
        let data = tempfile::tempdir().unwrap();
        let source = data.path().join("release");
        let loaded = data.path().join("loaded");
        let pin = bundle(&source, "release");
        install(&source, &loaded, &pin).unwrap();
        fs::write(loaded.join("extra.js"), "stale").unwrap();
        fs::write(source.join("loader.js"), "changed").unwrap();
        assert!(install(&source, &loaded, &pin).is_err());
        assert!(loaded.join("extra.js").exists());
        fs::write(source.join("loader.js"), "release").unwrap();
        install(&source, &loaded, &pin).unwrap();
        assert_eq!(inventory::read_tree(&loaded).unwrap().digest, pin);
        assert!(!loaded.join("extra.js").exists());
    }
}
