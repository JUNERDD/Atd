use super::ModuleWindows;
use crate::capabilities::file_dialogs;
use ai_win_core::capabilities::{
    files::safe_name,
    surfaces::{DocumentToken, RendererSurface::Panel},
};
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf, Prefix},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver},
    },
};
use windows::{
    Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_SHARE_READ, GetDriveTypeW,
    },
    core::HSTRING,
};

const LIMIT: u64 = 64 * 1024 * 1024;
const MAX_FILES: usize = 10;
const CANCELLED: &str = "The attachment request was cancelled.";
const FAILED: &str = "Windows could not attach the selected files.";
static PICKING: AtomicBool = AtomicBool::new(false);

type Reply = Receiver<Result<(Vec<Value>, bool), String>>;

struct Picker;

impl Picker {
    fn begin() -> Result<Self, String> {
        PICKING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self)
            .map_err(|_| "An attachment request is already open.".into())
    }
}

impl Drop for Picker {
    fn drop(&mut self) {
        PICKING.store(false, Ordering::Release);
    }
}

impl ModuleWindows {
    pub(crate) fn compose_files_available(&self, token: DocumentToken) -> bool {
        self.surfaces_app().is_ok_and(|app| {
            token.surface() == Panel
                && self.document(Panel) == Some(token)
                && self.owner(Panel).is_ok()
                && app.relay.endpoint().is_some()
        })
    }

    pub(crate) fn pick_compose_files(
        &self,
        token: DocumentToken,
        live: Arc<AtomicBool>,
        remaining: usize,
    ) -> Result<Reply, String> {
        let picker = Picker::begin()?;
        if !self.compose_files_available(token) {
            return Err(CANCELLED.into());
        }
        let app = self.surfaces_app()?;
        let owner = self.owner(Panel)?.hwnd;
        let relay = app.relay.clone();
        let endpoint = relay.endpoint().ok_or(CANCELLED)?;
        let import = app.host.drop_importer();
        let wake = app.wake.clone();
        let expected = endpoint.clone();
        let active =
            move || live.load(Ordering::Acquire) && relay.endpoint().as_ref() == Some(&expected);
        if !active() || !endpoint.owner_is_current() {
            return Err(CANCELLED.into());
        }
        let paths = file_dialogs::pick(owner, &Value::Null, true, false).map_err(|_| FAILED)?;
        if self.document(Panel) != Some(token)
            || self
                .owner(Panel)
                .ok()
                .is_none_or(|window| window.hwnd != owner)
            || !active()
            || !endpoint.owner_is_current()
        {
            return Err(CANCELLED.into());
        }
        let (tx, rx) = mpsc::sync_channel(1);
        if paths.len() > remaining.min(MAX_FILES) {
            return Err(FAILED.into());
        }
        if paths.is_empty() {
            let _ = tx.send(Ok((Vec::new(), false)));
            return Ok(rx);
        }
        std::thread::Builder::new()
            .name("atd-compose-attachments".into())
            .spawn(move || {
                let _picker = picker;
                let result = attach(paths, active, |paths| import(&endpoint, paths));
                let _ = tx.send(result);
                wake();
            })
            .map_err(|_| FAILED)?;
        Ok(rx)
    }
}

fn attach(
    paths: Vec<PathBuf>,
    active: impl Fn() -> bool,
    import: impl FnOnce(&[PathBuf]) -> Result<Value, String>,
) -> Result<(Vec<Value>, bool), String> {
    if !active() {
        return Err(CANCELLED.into());
    }
    if paths.len() > MAX_FILES {
        return Err(FAILED.into());
    }
    let staging = tempfile::Builder::new()
        .prefix("atd-compose-")
        .tempdir()
        .map_err(|_| FAILED)?;
    if !local(staging.path()) {
        return Err(FAILED.into());
    }
    let mut staged = Vec::with_capacity(paths.len());
    for (index, path) in paths.iter().enumerate() {
        if !active() {
            return Err(CANCELLED.into());
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(safe_name)
            .ok_or(FAILED)?;
        let mut source = selected_file(path)?;
        let folder = staging.path().join(index.to_string());
        fs::create_dir(&folder).map_err(|_| FAILED)?;
        let dest = folder.join(name);
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&dest)
            .map_err(|_| FAILED)?;
        copy_selected(&mut source, &mut file, LIMIT, &active)?;
        staged.push(dest);
    }
    if !active() {
        return Err(CANCELLED.into());
    }
    let result = import(&staged).map_err(|_| FAILED)?;
    if !active() {
        return Err(CANCELLED.into());
    }
    file_references(&result)
}

fn selected_file(path: &Path) -> Result<File, String> {
    if !local(path) {
        return Err(FAILED.into());
    }
    let actual = path.canonicalize().map_err(|_| FAILED)?;
    if !local(&actual) {
        return Err(FAILED.into());
    }
    let metadata = fs::symlink_metadata(path).map_err(|_| FAILED)?;
    let rejected = FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_OFFLINE;
    if !metadata.is_file() || metadata.file_attributes() & rejected.0 != 0 {
        return Err(FAILED.into());
    }
    let source = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(actual)
        .map_err(|_| FAILED)?;
    let metadata = source.metadata().map_err(|_| FAILED)?;
    if metadata.is_file() && metadata.file_attributes() & rejected.0 == 0 && metadata.len() <= LIMIT
    {
        Ok(source)
    } else {
        Err(FAILED.into())
    }
}

fn local(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let disk = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) if path.is_absolute() => letter,
        _ => return false,
    };
    let root = HSTRING::from(format!("{}:\\", char::from(disk)));
    // SAFETY: Windows reads the fixed, NUL-terminated drive root.
    unsafe { GetDriveTypeW(&root) == 3 }
}

fn copy_selected(
    source: &mut impl Read,
    destination: &mut impl Write,
    limit: u64,
    active: impl Fn() -> bool,
) -> Result<(), String> {
    let mut bytes = [0; 32 * 1024];
    let mut written = 0;
    loop {
        if !active() {
            return Err(CANCELLED.into());
        }
        let count = source.read(&mut bytes).map_err(|_| FAILED)?;
        written += count as u64;
        if written > limit {
            return Err(FAILED.into());
        }
        if count == 0 {
            return Ok(());
        }
        if !active() {
            return Err(CANCELLED.into());
        }
        destination.write_all(&bytes[..count]).map_err(|_| FAILED)?;
    }
}

fn file_references(result: &Value) -> Result<(Vec<Value>, bool), String> {
    let files = result["resources"]
        .as_array()
        .filter(|items| items.len() <= MAX_FILES)
        .ok_or(FAILED)?;
    let skipped = result["failures"]
        .as_array()
        .is_some_and(|items| !items.is_empty());
    let mut refs = Vec::with_capacity(files.len());
    for file in files {
        let id = file["id"].as_str().filter(|id| {
            (1..=128).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        });
        let name = file["name"].as_str().and_then(safe_name);
        let bytes = file["size"].as_u64().filter(|size| *size <= LIMIT);
        let mime = file["type"]
            .as_str()
            .filter(|kind| (1..=100).contains(&kind.len()));
        let Some((((id, name), bytes), mime)) = id.zip(name).zip(bytes).zip(mime) else {
            return Err(FAILED.into());
        };
        refs.push(serde_json::json!({"id":id,"name":name,"size":bytes,"type":mime}));
    }
    Ok((refs, skipped))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn refuses_oversize_content_and_cancelled_reads_do_not_write_the_chunk() {
        let mut target = Vec::new();
        assert!(copy_selected(&mut &b"abc"[..], &mut target, 2, || true).is_err());
        assert!(target.is_empty());
        let calls = Cell::new(0);
        assert!(
            copy_selected(&mut &b"abc"[..], &mut target, 10, || {
                calls.set(calls.get() + 1);
                calls.get() == 1
            })
            .is_err()
        );
        assert!(target.is_empty());
    }

    #[test]
    fn never_passes_path_fields_or_invalid_resource_identifiers_to_the_overlay() {
        let mut result = serde_json::json!({"resources":[
            {"id":"file_1","name":"test.txt","size":3,"type":"text/plain","path":"private"}
        ]});
        let (refs, _) = file_references(&result).unwrap();
        assert!(refs[0].get("path").is_none());
        result["resources"][0]["id"] = serde_json::json!("../private");
        assert!(file_references(&result).is_err());
    }
}
