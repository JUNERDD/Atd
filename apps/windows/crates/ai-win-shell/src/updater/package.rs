use super::policy::{ARCH, Asset, LIMIT, Trust};
use crate::authenticode::{
    catalog_member, catalog_member_cached, hold, product, product_online, sha256,
};
use std::{
    collections::HashSet,
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::Path,
};

pub fn verify(dir: &Path, asset: &Asset, path: &Path, reconstructed: bool) -> Result<File, String> {
    verify_with_mode(dir, asset, path, reconstructed, true)
}

pub fn verify_cached(
    dir: &Path,
    asset: &Asset,
    path: &Path,
    reconstructed: bool,
) -> Result<File, String> {
    verify_with_mode(dir, asset, path, reconstructed, false)
}

fn verify_with_mode(
    dir: &Path,
    asset: &Asset,
    path: &Path,
    reconstructed: bool,
    online: bool,
) -> Result<File, String> {
    asset.check()?;
    let trust = metadata_with_mode(dir, asset, online)?;
    let signer = trust.leaf_sha256.clone();
    let cat = dir.join(asset.sidecar("cat"));
    let mut full = hold(path)?;
    let size = full.metadata().map_err(|e| e.to_string())?.len();
    if size >= LIMIT || size == 0 || (!reconstructed && size != asset.size) {
        return Err("Invalid package size.".into());
    }
    let catalog_signer = if online {
        catalog_member(&cat, path, &full)?
    } else {
        catalog_member_cached(&cat, path, &full)?
    };
    if catalog_signer != signer {
        return Err("Package and metadata have different catalog signers.".into());
    }
    trust.accepts(asset, &signer, &sha256(&mut full)?, reconstructed)?;
    if asset.kind == "Full" {
        verify_payload(&full, asset, &signer, online)?;
    }
    Ok(full)
}

pub(super) const PRODUCTS: [&str; 9] = [
    "Atd.exe",
    "atd-computer-driver.exe",
    "atd-sandbox-helper.exe",
    "atd-chrome-host.exe",
    "atd-install-integration.exe",
    "atd_explorer_ext.dll",
    "bin/atd.exe",
    "Squirrel.exe",
    "Atd_ExecutionStub.exe",
];

fn verify_payload(file: &File, asset: &Asset, leaf: &str, online: bool) -> Result<(), String> {
    super::canonical::validate(file).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let mut products = HashSet::new();
    let mut spec = None;
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().replace('\\', "/");
        if name.ends_with(".nuspec") {
            if spec.is_some() || entry.size() > 256 * 1024 {
                return Err("Invalid package manifest.".into());
            }
            let mut text = String::new();
            entry.read_to_string(&mut text).map_err(|e| e.to_string())?;
            spec = Some(
                velopack::bundle::read_manifest_from_string(&text).map_err(|e| e.to_string())?,
            );
        }
        let Some(relative) = name
            .strip_prefix("lib/")
            .and_then(|s| s.split_once('/'))
            .map(|(_, s)| s)
        else {
            continue;
        };
        let Some(product_name) = PRODUCTS.iter().find(|n| n.eq_ignore_ascii_case(relative)) else {
            continue;
        };
        if !products.insert(product_name) || entry.size() >= LIMIT || entry.is_symlink() {
            return Err(format!("Invalid product member {name}."));
        }
        let path = temp.path().join(
            Path::new(product_name)
                .file_name()
                .ok_or("Invalid member.")?,
        );
        let path = if relative.starts_with("bin/") {
            temp.path().join("atd-cli.exe")
        } else {
            path
        };
        let mut out = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&path)
            .map_err(|e| e.to_string())?;
        let expected =
            super::member::Member::extract(&mut entry, &mut out).map_err(|e| e.to_string())?;
        drop(out);
        let mut held = hold(&path)?;
        expected.verify(&mut held).map_err(|e| e.to_string())?;
        machine(&mut held)?;
        if online {
            product_online(&path, &held, leaf)?;
        } else {
            product(&path, &held, leaf)?;
        }
    }
    let spec = spec.ok_or("Missing package manifest.")?;
    if products.len() != PRODUCTS.len()
        || spec.id != "Atd"
        || spec.version.to_string() != asset.version
        || spec.channel != format!("win-{ARCH}")
        || !spec
            .main_exe
            .eq_ignore_ascii_case("atd-install-integration.exe")
    {
        return Err(
            "The package lacks the expected product group, version, channel or installer entry."
                .into(),
        );
    }
    Ok(())
}

fn machine(file: &mut File) -> Result<(), String> {
    let mut header = [0; 64];
    file.read_exact(&mut header).map_err(|e| e.to_string())?;
    if &header[..2] != b"MZ" {
        return Err("Missing product PE header.".into());
    }
    let offset = u32::from_le_bytes(
        header[60..64]
            .try_into()
            .map_err(|_| "Invalid PE offset.")?,
    );
    file.seek(SeekFrom::Start(offset.into()))
        .map_err(|e| e.to_string())?;
    let mut pe = [0; 6];
    file.read_exact(&mut pe).map_err(|e| e.to_string())?;
    let arch = if ARCH == "arm64" { 0xaa64 } else { 0x8664 };
    if &pe[..4] != b"PE\0\0" || u16::from_le_bytes([pe[4], pe[5]]) != arch {
        return Err("The product PE architecture differs from the release channel.".into());
    }
    Ok(())
}

pub fn metadata(dir: &Path, asset: &Asset) -> Result<Trust, String> {
    metadata_with_mode(dir, asset, true)
}

pub fn metadata_cached(dir: &Path, asset: &Asset) -> Result<Trust, String> {
    metadata_with_mode(dir, asset, false)
}

fn metadata_with_mode(dir: &Path, asset: &Asset, online: bool) -> Result<Trust, String> {
    let sidecar = dir.join(asset.sidecar("trust.json"));
    let cat = dir.join(asset.sidecar("cat"));
    let mut settings = hold(&sidecar)?;
    let signer = if online {
        catalog_member(&cat, &sidecar, &settings)?
    } else {
        catalog_member_cached(&cat, &sidecar, &settings)?
    };
    if settings.metadata().map_err(|e| e.to_string())?.len() > 128 * 1024 {
        return Err("Oversize release trust document.".into());
    }
    settings.rewind().map_err(|e| e.to_string())?;
    let trust: Trust = serde_json::from_reader(&settings).map_err(|e| e.to_string())?;
    if !trust.matches_domain()
        || trust.leaf_sha256 != signer
        || trust.arch != ARCH
        || trust.version != asset.version
        || trust.flavor != "release"
        || trust.package_id != "Atd"
    {
        return Err("Mismatched release trust identity.".into());
    }
    Ok(trust)
}
