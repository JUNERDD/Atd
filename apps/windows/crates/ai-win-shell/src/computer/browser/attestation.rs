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

/// The M2 service discards the archive after verification and activation. The manifest in
/// writable data cannot authenticate itself. The Atd build must embed the digest of the exact
/// addon.json member of its pinned archive and the digest of the final signed Node executable.
pub(super) fn verify(root: &Path, node: &Path, version: &str) -> Result<Payload, String> {
    let node_pin = option_env!("ATD_WINDOWS_BROWSER_NODE_SHA256")
        .filter(|value| valid_hash(value))
        .ok_or("This Windows build does not attest its bundled browser worker Node executable")?;
    let manifest_pin = option_env!("ATD_WINDOWS_BROWSER_MANIFEST_SHA256")
        .filter(|value| valid_hash(value))
        .ok_or("This Windows build does not attest its installed browser worker manifest")?;
    let node_path = node;
    let node = fixed_file(node).map_err(|_| "The bundled Node executable is unavailable")?;
    if !signed_node(&node, node_path) || digest(&node, MAX_FILE).as_deref() != Some(node_pin) {
        return Err("The bundled Node executable failed its build content check".into());
    }
    let mut manifest = fixed_file(&root.join("addon.json"))
        .map_err(|_| "The verified browser worker manifest is unavailable")?;
    let mut bytes = Vec::new();
    (&mut manifest)
        .take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The browser worker manifest could not be read")?;
    if bytes.len() > 1024 * 1024 || format!("{:x}", Sha256::digest(&bytes)) != manifest_pin {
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
