use super::{authenticode, bundle_view::Bundle, physical, policy};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, Read, Seek},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use windows::{
    Win32::{Foundation::ERROR_HANDLE_EOF, Storage::FileSystem::*},
    core::HSTRING,
};
use zip::ZipArchive;

pub(super) fn check(
    root: &Path,
    evidence: Option<(&Path, &str)>,
    registration: Option<&super::arp_record::Record>,
) -> Result<(), String> {
    let partial_arp = registration.is_some();
    let _root = physical::directories(root)?;
    streams(root)?;
    if !partial_arp && root.read_dir().map_err(|e| e.to_string())?.next().is_none() {
        return Ok(());
    }
    let (setup, sha) =
        evidence.ok_or("A nonempty unregistered install needs its signed Setup source.")?;
    let held = signed_setup(setup, sha)?;
    let bundle = Bundle::from_setup(&held).map_err(|e| e.to_string())?;
    let mut zip = ZipArchive::new(bundle.clone()).map_err(|e| e.to_string())?;
    let mut files = BTreeMap::new();
    let mut directories = BTreeSet::from([PathBuf::from("packages")]);
    let mut spec = None;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_owned();
        if name.ends_with(".nuspec") && spec.replace(i).is_some() {
            return Err("Ambiguous installer manifest.".into());
        }
        if entry.is_dir() {
            continue;
        }
        let Some((_, rel)) = name.strip_prefix("lib/").and_then(|s| s.split_once('/')) else {
            continue;
        };
        let local = match rel {
            "Squirrel.exe" => PathBuf::from("Update.exe"),
            "Atd_ExecutionStub.exe" => PathBuf::from("Atd.exe"),
            _ => Path::new("current").join(rel),
        };
        for parent in local.ancestors().skip(1) {
            directories.insert(parent.to_owned());
        }
        if files.insert(local, i).is_some() {
            return Err("Ambiguous installer members.".into());
        }
    }
    let mut text = String::new();
    let spec = spec.ok_or("Missing installer manifest.")?;
    let sq_version = Path::new("current/sq.version");
    files.entry(sq_version.into()).or_insert(spec);
    zip.by_index(spec)
        .map_err(|e| e.to_string())?
        .take(256 * 1024)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    let manifest = velopack::bundle::read_manifest_from_string(&text).map_err(|e| e.to_string())?;
    let version = env!("ATD_APP_VERSION");
    if manifest.id != "Atd"
        || manifest.version.to_string() != version
        || manifest.channel != format!("win-{}", policy::ARCH)
    {
        return Err("Wrong repair installer identity.".into());
    }
    // A matching short prefix is not evidence of a previous installation.
    let updater = root.join("Update.exe");
    let mut anchor = authenticode::hold(&updater)
        .map_err(|_| "Interrupted installation lacks a complete signed Update.exe. Preserve it for manual recovery.")?;
    physical::identity(&updater, &anchor, false)?;
    let expected = super::member::Member::updater(bundle.clone(), &mut io::sink())
        .map_err(|e| e.to_string())?;
    expected.verify(&mut anchor).map_err(
        |_| "Incomplete or foreign updater. Preserve this directory for manual recovery.",
    )?;
    authenticode::product(
        &updater,
        &anchor,
        option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or("Missing installer signer.")?,
    )?;
    let cache = PathBuf::from(format!("packages/Atd-{version}-full.nupkg"));
    let mut seen = BTreeSet::new();
    let mut cached = false;
    let mut pending = vec![PathBuf::new()];
    while let Some(prefix) = pending.pop() {
        let path = root.join(&prefix);
        let _dir = physical::directory(&path)?;
        for item in fs::read_dir(&path).map_err(|e| e.to_string())? {
            let item = item.map_err(|e| e.to_string())?;
            let relative = prefix.join(item.file_name());
            let path = item.path();
            let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                return Err("Redirected object in interrupted installation.".into());
            }
            streams(&path)?;
            if meta.is_dir() && directories.contains(&relative) {
                pending.push(relative);
                continue;
            }
            let mut actual = authenticode::hold(&path)?;
            physical::identity(&path, &actual, false)?;
            let result = if let Some(index) = files.get(&relative) {
                seen.insert(relative.clone());
                let mut result = matches_member(
                    &mut actual,
                    zip.by_index(*index).map_err(|e| e.to_string())?,
                    partial_arp,
                );
                if result.is_err() && relative == sq_version && *index != spec {
                    actual.rewind().map_err(|e| e.to_string())?;
                    result = matches_member(
                        &mut actual,
                        zip.by_index(spec).map_err(|e| e.to_string())?,
                        partial_arp,
                    );
                }
                result
            } else if relative == cache {
                cached = true;
                matches_member(&mut actual, bundle.clone(), partial_arp)
            } else if relative == Path::new("packages/.velopack_lock") && meta.len() == 0 {
                Ok(())
            } else {
                return Err(format!(
                    "Unowned object in interrupted installation: {relative:?}"
                ));
            };
            result.map_err(|e| format!("Unowned interrupted file {relative:?}: {e}"))?;
        }
    }
    if let Some(record) = registration {
        if seen.len() != files.len() || !cached {
            return Err(
                "The partial uninstall registration lacks a complete signed installation.".into(),
            );
        }
        super::partial_arp::verify(record, root, &manifest, None)?;
    }
    Ok(())
}

pub(super) fn signed_setup(setup: &Path, sha: &str) -> Result<File, String> {
    let mut held = authenticode::hold(setup)?;
    if !policy::digest(sha) || authenticode::sha256(&mut held)? != sha {
        return Err("Incorrect inner installer digest.".into());
    }
    authenticode::product(
        setup,
        &held,
        option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or("Missing installer signer.")?,
    )?;
    Ok(held)
}

fn matches_member(actual: &mut File, mut source: impl Read, complete: bool) -> io::Result<()> {
    let mut observed = [0; 65536];
    let mut expected = [0; 65536];
    loop {
        let n = actual.read(&mut observed)?;
        if n == 0 {
            if complete && source.read(&mut expected[..1])? != 0 {
                return Err(io::Error::other("Incomplete installed member."));
            }
            return Ok(());
        }
        source.read_exact(&mut expected[..n])?;
        if observed[..n] != expected[..n] {
            return Err(io::Error::other("File differs from signed installer."));
        }
    }
}
pub(super) fn streams(path: &Path) -> Result<(), String> {
    let mut data = WIN32_FIND_STREAM_DATA::default();
    // SAFETY: Enumerate metadata for this physical object. Close the opened search on every path.
    unsafe {
        let h = match FindFirstStreamW(
            &HSTRING::from(path.as_os_str()),
            FindStreamInfoStandard,
            (&raw mut data).cast(),
            None,
        ) {
            Ok(h) => h,
            Err(e) if e.code() == ERROR_HANDLE_EOF.to_hresult() => return Ok(()),
            Err(e) => return Err(e.to_string()),
        };
        let result = loop {
            let n = data
                .cStreamName
                .iter()
                .position(|v| *v == 0)
                .unwrap_or(data.cStreamName.len());
            if !data.cStreamName[..n]
                .iter()
                .copied()
                .eq("::$DATA".encode_utf16())
            {
                break Err("Unexpected named stream in repair target.".into());
            }
            match FindNextStreamW(h, (&raw mut data).cast()) {
                Ok(()) => (),
                Err(e) if e.code() == ERROR_HANDLE_EOF.to_hresult() => break Ok(()),
                Err(e) => break Err(e.to_string()),
            }
        };
        let _ = FindClose(h);
        result
    }
}
