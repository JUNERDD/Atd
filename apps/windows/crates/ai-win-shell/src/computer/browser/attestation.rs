use super::{
    manifest_contract::{MAX_FILE, manifest_files, valid_hash},
    paths::{fixed_file, fixed_root, same_path},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::File,
    io::{Read, Seek, SeekFrom},
    os::windows::io::AsRawHandle,
    path::{Path, PathBuf},
};

use windows::{
    Win32::{
        Foundation::{HANDLE, HWND},
        Security::WinTrust::*,
    },
    core::{HSTRING, PCWSTR},
};

pub(super) struct Payload {
    pub _node: File,
    pub _manifest: File,
    pub files: Vec<(PathBuf, File)>,
    _directories: Vec<File>,
}

struct Pins {
    node: String,
    manifest: String,
}

#[cfg(debug_assertions)]
fn pins(archive: &str) -> Result<Pins, String> {
    let shell = std::env::current_exe().map_err(|_| "The Atd executable is unavailable")?;
    let hashes = super::super::chrome::dev_program_hashes(&shell)
        .map_err(|_| "The debug browser worker build receipt could not be authenticated")?;
    debug_pins(&hashes, archive)
}

#[cfg(debug_assertions)]
fn debug_pins(
    hashes: &std::collections::BTreeMap<String, String>,
    archive: &str,
) -> Result<Pins, String> {
    if !valid_hash(archive)
        || hashes.get("computer-browser/archive").map(String::as_str) != Some(archive)
    {
        return Err("The installed browser add-on is not from this debug build".into());
    }
    let get = |key| {
        hashes
            .get(key)
            .filter(|hash| valid_hash(hash))
            .cloned()
            .ok_or_else(|| "The debug browser worker build receipt is incomplete".to_owned())
    };
    Ok(Pins {
        node: get("resources/node/node.exe")?,
        manifest: get("computer-browser/addon.json")?,
    })
}

#[cfg(not(debug_assertions))]
fn pins(_archive: &str) -> Result<Pins, String> {
    let issued = |value: Option<&str>, missing: &str| {
        value
            .filter(|value| valid_hash(value))
            .map(str::to_owned)
            .ok_or_else(|| missing.to_owned())
    };
    Ok(Pins {
        node: issued(
            option_env!("ATD_WINDOWS_BROWSER_NODE_SHA256"),
            "This release does not attest its bundled browser worker Node executable",
        )?,
        manifest: issued(
            option_env!("ATD_WINDOWS_BROWSER_MANIFEST_SHA256"),
            "This release does not attest its installed browser worker manifest",
        )?,
    })
}

/// M2 verifies and activates the archive before discarding it. Its extracted manifest cannot
/// authenticate itself, so use the archive's manifest hash and the signed Node hash from this build.
pub(super) fn verify(
    root: &Path,
    node: &Path,
    version: &str,
    archive: &str,
) -> Result<Payload, String> {
    let pins = pins(archive)?;
    let node_path = node;
    let node = fixed_file(node).map_err(|_| "The bundled Node executable is unavailable")?;
    if !signed_node(&node, node_path)
        || digest(&node, MAX_FILE).as_deref() != Some(pins.node.as_str())
    {
        return Err("The bundled Node executable failed its build content check".into());
    }
    let mut manifest = fixed_file(&root.join("addon.json"))
        .map_err(|_| "The verified browser worker manifest is unavailable")?;
    let mut bytes = Vec::new();
    (&mut manifest)
        .take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The browser worker manifest could not be read")?;
    if bytes.len() > 1024 * 1024 || format!("{:x}", Sha256::digest(&bytes)) != pins.manifest {
        return Err("The browser worker manifest did not match the build attestation".into());
    }
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "The attested browser worker manifest is invalid")?;
    let files =
        manifest_files(&value, version).ok_or("The attested browser worker layout is invalid")?;
    let mut held = Vec::with_capacity(files.len());
    let mut names = HashSet::new();
    let mut directories = Vec::new();
    let node_parent = node_path
        .parent()
        .ok_or("The bundled executable folder is invalid")?;
    for folder in [root, node_parent] {
        pin_directory(folder, &mut names, &mut directories)?;
    }
    for entry in files {
        let path = root.join(
            entry["path"]
                .as_str()
                .ok_or("Missing browser worker asset path")?,
        );
        for folder in path
            .ancestors()
            .skip(1)
            .take_while(|folder| *folder != root)
        {
            pin_directory(folder, &mut names, &mut directories)?;
        }
        let file = fixed_file(&path).map_err(|_| "A browser worker asset is unavailable")?;
        let size = entry["size"]
            .as_u64()
            .ok_or("The browser worker asset size is invalid")?;
        if file.metadata().ok().map(|metadata| metadata.len()) != Some(size)
            || digest(&file, size).as_deref() != entry["sha256"].as_str()
        {
            return Err("A browser worker asset failed its build content check".into());
        }
        held.push((path, file));
    }
    Ok(Payload {
        _node: node,
        _manifest: manifest,
        files: held,
        _directories: directories,
    })
}

fn pin_directory(
    path: &Path,
    names: &mut HashSet<PathBuf>,
    held: &mut Vec<File>,
) -> Result<(), String> {
    if names.insert(path.to_owned()) {
        let (actual, directory) =
            fixed_root(path).map_err(|_| "An attested directory is unavailable")?;
        if !same_path(path, &actual) {
            return Err("An attested directory was redirected".into());
        }
        held.push(directory);
    }
    Ok(())
}

fn signed_node(file: &File, path: &Path) -> bool {
    let path = HSTRING::from(path.as_os_str());
    let mut file_info = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(path.as_ptr()),
        hFile: HANDLE(file.as_raw_handle()),
        ..Default::default()
    };
    let mut info = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUnionChoice: WTD_CHOICE_FILE,
        dwUIChoice: WTD_UI_NONE,
        Anonymous: WINTRUST_DATA_0 {
            pFile: &mut file_info,
        },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_DISABLE_MD2_MD4,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: Verification and closing share the same live path, file and provider state.
    unsafe {
        let result = WinVerifyTrust(HWND::default(), &mut action, (&raw mut info).cast());
        info.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(HWND::default(), &mut action, (&raw mut info).cast());
        result == 0
    }
}

fn digest(mut file: &File, limit: u64) -> Option<String> {
    file.seek(SeekFrom::Start(0)).ok()?;
    let mut hasher = Sha256::new();
    let mut bounded = file.take(limit + 1);
    let mut buffer = [0u8; 65536];
    let mut read = 0u64;
    loop {
        let length = bounded.read(&mut buffer).ok()?;
        if length == 0 {
            return Some(format!("{:x}", hasher.finalize()));
        }
        read += length as u64;
        if read > limit {
            return None;
        }
        hasher.update(&buffer[..length]);
    }
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;

    #[test]
    fn debug_pins_bind_the_full_archive_and_both_payload_hashes() {
        let archive = "a".repeat(64);
        let mut hashes = [
            ("computer-browser/archive".into(), archive.clone()),
            ("resources/node/node.exe".into(), "b".repeat(64)),
            ("computer-browser/addon.json".into(), "c".repeat(64)),
        ]
        .into_iter()
        .collect();
        let actual = debug_pins(&hashes, &archive).unwrap();
        assert_eq!(actual.node, "b".repeat(64));
        assert_eq!(actual.manifest, "c".repeat(64));
        assert!(debug_pins(&hashes, &format!("{}d", &archive[..63])).is_err());
        hashes.remove("resources/node/node.exe");
        assert!(debug_pins(&hashes, &archive).is_err());
    }
}
