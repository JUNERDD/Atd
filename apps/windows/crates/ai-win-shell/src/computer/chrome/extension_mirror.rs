use serde_json::{Value, json};
use std::{
    fs,
    io::{self, Read, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    thread,
    time::Duration,
};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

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
        return if valid_bundle(&path).is_ok() {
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
    let Ok(build) = valid_bundle(&source) else {
        return ordinary("unbundled");
    };
    let Some(local) = local_app_data() else {
        return ordinary("failed");
    };
    let destination = local.join(hello::APP_ID).join("Atd for Chrome");
    if install(&source, &destination, &build).is_err() {
        return ordinary("failed");
    }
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

fn valid_bundle(path: &Path) -> io::Result<String> {
    if !path.is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    safe(&fs::symlink_metadata(path)?)?;
    safe(&fs::symlink_metadata(path.join(MANIFEST))?)?;
    stamp(path)
}

fn stamp(path: &Path) -> io::Result<String> {
    let file = path.join(STAMP);
    safe(&fs::symlink_metadata(&file)?)?;
    let value: Value = serde_json::from_reader(fs::File::open(file)?.take(1024))?;
    value["build"]
        .as_str()
        .filter(|s| (1..=64).contains(&s.len()))
        .map(str::to_owned)
        .ok_or_else(|| io::ErrorKind::InvalidData.into())
}

fn install(source: &Path, destination: &Path, build: &str) -> io::Result<()> {
    if valid_bundle(destination).as_deref().ok() == Some(build) {
        return Ok(());
    }
    let parent = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    safe(&fs::symlink_metadata(parent)?)?;
    let staged = tempfile::tempdir_in(parent)?;
    let mut assets = Vec::new();
    collect(source, Path::new(""), &mut assets)?;
    for file in &assets {
        let target = staged.path().join(file);
        fs::create_dir_all(target.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
        fs::copy(source.join(file), target)?;
    }
    fs::create_dir_all(destination)?;
    safe(&fs::symlink_metadata(destination)?)?;
    // Hashed assets can coexist with the running build. Publish the next manifest and stamp
    // only after its files are in place. The stamp triggers the unpacked extension's reload.
    for file in assets
        .iter()
        .filter(|p| p.as_os_str() != MANIFEST && p.as_os_str() != STAMP)
        .map(PathBuf::as_path)
        .chain([Path::new(MANIFEST), Path::new(STAMP)])
    {
        check_parents(destination, file)?;
        replace_file(
            &destination.join(file),
            &fs::read(staged.path().join(file))?,
        )?;
    }
    Ok(())
}

fn check_parents(root: &Path, relative: &Path) -> io::Result<()> {
    let mut path = root.to_path_buf();
    let Some(parent) = relative.parent() else {
        return Ok(());
    };
    for component in parent.components() {
        path.push(component);
        match fs::create_dir(&path) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                safe(&fs::symlink_metadata(&path)?)?
            }
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn collect(root: &Path, parent: &Path, assets: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in fs::read_dir(root.join(parent))? {
        let entry = entry?;
        let metadata = fs::symlink_metadata(entry.path())?;
        safe(&metadata)?;
        let relative = parent.join(entry.file_name());
        if metadata.is_dir() {
            collect(root, &relative, assets)?;
        } else if metadata.is_file() {
            assets.push(relative);
        } else {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    Ok(())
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

    #[test]
    fn mirror_replaces_stamp_after_publishing_new_assets() {
        let data = tempfile::tempdir().unwrap();
        let src = data.path().join("bundled");
        let dst = data.path().join("loaded");
        fs::create_dir(&src).unwrap();
        fs::write(src.join(MANIFEST), "{}").unwrap();
        fs::write(src.join(STAMP), r#"{"build":"one"}"#).unwrap();
        fs::write(src.join("one.js"), "one").unwrap();
        install(&src, &dst, "one").unwrap();
        fs::write(src.join(STAMP), r#"{"build":"two"}"#).unwrap();
        fs::write(src.join("two.js"), "two").unwrap();
        install(&src, &dst, "two").unwrap();
        assert_eq!(stamp(&dst).unwrap(), "two");
        assert_eq!(fs::read_to_string(dst.join("two.js")).unwrap(), "two");
        assert_eq!(fs::read_to_string(dst.join("one.js")).unwrap(), "one");
    }
}
