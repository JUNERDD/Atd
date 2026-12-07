use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{self, Read},
    os::windows::fs::OpenOptionsExt,
    path::Path,
};
use windows::Win32::Storage::FileSystem::{FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ};

use super::{MANIFEST, STAMP, safe};

const MAX_ASSETS: usize = 8192;
const MAX_BYTES: u64 = 256 * 1024 * 1024;
const MAX_PATH_BYTES: usize = 512;
const MAX_MANIFEST: u64 = 1024 * 1024;

pub(super) struct Inventory {
    pub build: String,
    pub digest: String,
    pub paths: Vec<String>,
}

pub(super) fn read_tree(root: &Path) -> io::Result<Inventory> {
    if !root.is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    directory(root)?;
    let mut build = None;
    let mut manifest = None;
    let mut paths = Vec::new();
    collect(root, "", &mut paths)?;
    paths.sort_unstable();
    let mut paths_seen = HashSet::new();
    let mut total = 0u64;
    let mut digest = Sha256::new();
    for path in &paths {
        if !paths_seen.insert(path.to_ascii_lowercase()) {
            return Err(invalid());
        }
        let mut file = opened(&root.join(path))?;
        let size = file.metadata()?.len();
        total = total
            .checked_add(size)
            .filter(|sum| *sum <= MAX_BYTES)
            .ok_or_else(invalid)?;
        let mut content = Sha256::new();
        match path.as_str() {
            MANIFEST => {
                let bytes = read_bounded(&mut file, MAX_MANIFEST)?;
                manifest = Some(serde_json::from_slice::<Value>(&bytes)?);
                content.update(bytes);
            }
            STAMP => {
                let bytes = read_bounded(&mut file, 1024)?;
                build = Some(stamp(serde_json::from_slice(&bytes)?)?);
                content.update(bytes);
            }
            _ => {
                if io::copy(&mut (&mut file).take(size + 1), &mut content)? != size {
                    return Err(invalid());
                }
            }
        }
        digest.update(format!("{path}\0{:x}\n", content.finalize()));
    }
    if !manifest.is_some_and(|manifest| manifest["manifest_version"] == 3) {
        return Err(invalid());
    }
    Ok(Inventory {
        build: build.ok_or_else(invalid)?,
        digest: format!("{:x}", digest.finalize()),
        paths,
    })
}

pub(super) fn bundle_stamp(root: &Path) -> io::Result<String> {
    if !root.is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    directory(root)?;
    let manifest = read_json(root, MANIFEST, MAX_MANIFEST)?;
    if manifest["manifest_version"] != 3 {
        return Err(invalid());
    }
    stamp(read_json(root, STAMP, 1024)?)
}

fn stamp(value: Value) -> io::Result<String> {
    value["build"]
        .as_str()
        .filter(|stamp| (1..=64).contains(&stamp.len()))
        .map(str::to_owned)
        .ok_or_else(invalid)
}

pub(super) fn directory(path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    safe(&metadata)?;
    if !metadata.is_dir() {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn copy_tree(source: &Path, target: &Path, paths: &[String]) -> io::Result<()> {
    fs::create_dir(target)?;
    let mut copied = 0u64;
    for relative in paths {
        let destination = target.join(relative);
        fs::create_dir_all(destination.parent().ok_or_else(invalid)?)?;
        let mut output = File::create_new(destination)?;
        let mut input = opened(&source.join(relative))?;
        let size = input.metadata()?.len();
        copied = copied
            .checked_add(size)
            .filter(|sum| *sum <= MAX_BYTES)
            .ok_or_else(invalid)?;
        if io::copy(&mut (&mut input).take(size + 1), &mut output)? != size {
            return Err(invalid());
        }
        output.sync_all()?;
    }
    Ok(())
}

fn opened(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)?;
    let metadata = file.metadata()?;
    safe(&metadata)?;
    if !metadata.is_file() {
        return Err(invalid());
    }
    Ok(file)
}

fn read_json(root: &Path, name: &str, limit: u64) -> io::Result<Value> {
    Ok(serde_json::from_slice(&read_bounded(
        opened(&root.join(name))?,
        limit,
    )?)?)
}

fn read_bounded(file: impl Read, limit: u64) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    file.take(limit + 1).read_to_end(&mut data)?;
    if data.len() as u64 > limit {
        return Err(invalid());
    }
    Ok(data)
}

fn collect(root: &Path, parent: &str, files: &mut Vec<String>) -> io::Result<()> {
    for result in fs::read_dir(root.join(parent))? {
        let entry = result?;
        let name = entry.file_name().into_string().map_err(|_| invalid())?;
        if name.ends_with('.')
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
        {
            return Err(invalid());
        }
        let path = if parent.is_empty() {
            name
        } else {
            format!("{parent}/{name}")
        };
        if path.len() > MAX_PATH_BYTES {
            return Err(invalid());
        }
        let metadata = fs::symlink_metadata(entry.path())?;
        safe(&metadata)?;
        if metadata.is_dir() {
            collect(root, &path, files)?;
        } else if metadata.is_file() && files.len() < MAX_ASSETS {
            files.push(path);
        } else {
            return Err(invalid());
        }
    }
    Ok(())
}

pub(super) fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "Invalid browser extension bundle",
    )
}
