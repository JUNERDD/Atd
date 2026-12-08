// Velopack 1.2.161 can remove both extracted directories if the second rename fails.
// In that state neither the missing manifest nor the local pending receipt is an owner.
// Only the original version's signed Setup may reclaim this exact two-version layout.
use super::{
    authenticode,
    bundle_view::Bundle,
    interrupted, lost_registration,
    member::Member,
    package, physical,
    policy::{self, Asset},
    repair_source,
};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read},
    os::windows::{fs::MetadataExt, io::AsRawHandle},
    path::{Path, PathBuf},
};
use windows::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, GetFileInformationByHandle,
    },
};

pub(super) fn verify(root: &Path, evidence: (&Path, &str)) -> Result<(), String> {
    let _anchors = physical::directories(root)?;
    let setup = interrupted::signed_setup(evidence.0, evidence.1)?;
    let previous = Bundle::from_setup(&setup).map_err(|e| e.to_string())?;
    let (spec, size) = repair_source::manifest(previous.clone()).map_err(|e| e.to_string())?;
    let manifest = velopack::bundle::read_manifest_from_string(&spec).map_err(|e| e.to_string())?;
    let old = env!("ATD_APP_VERSION");
    let pin = option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or("Missing original release pin.")?;
    if manifest.id != "Atd"
        || manifest.version.to_string() != old
        || manifest.channel != format!("win-{}", policy::ARCH)
        || manifest.main_exe != "atd-install-integration.exe"
    {
        return Err(
            "Repair requires the signed Setup from the installation before the failed upgrade."
                .into(),
        );
    }

    let packages = root.join("packages");
    let _packages = physical::directory(&packages)?;
    let receipt = packages.join("atd-pending.json");
    let target = match fs::symlink_metadata(&receipt) {
        Ok(_) => {
            let mut record = checked(&receipt)?;
            if record.metadata().map_err(|e| e.to_string())?.len() > 16384 {
                return Err("Oversize pending update receipt.".into());
            }
            let mut bytes = Vec::new();
            record.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            Some(repair_source::pending(&bytes, old)?)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    let mut layout = Layout::inspect(root, old, target.as_ref())?;
    // vpk 1.2.161 vendor/update_{x64,arm64}.exe from the official NuGet archive
    // ac9be73846d9a7a76483f8684abd1503cd50703b992727429dcdc045589c5e08.
    // These unsigned image bodies have zero checksum and certificate slots and 8-byte alignment.
    let stock = if policy::ARCH == "arm64" {
        "260fb897a8c2c3a23fc7ab71d52938d5c757d585b26a496981d549d51c78c5ff"
    } else {
        "acefb4a2cb46cc77ed3c2364db17f8bd2a25e2197cfeae56cd85e88a7ac21ac5"
    };
    let mut historical_programs = vec![stock.to_owned()];
    let mut verified_target = None;
    if let Some(target) = &target {
        let path = packages.join(&target.file_name);
        let trust = package::metadata_cached(&packages, target)?;
        let mut full = package::verify_cached(&packages, target, &path, true)?;
        if authenticode::sha256(&mut full)? == target.sha256.to_ascii_lowercase()
            && full.metadata().map_err(|e| e.to_string())?.len() != target.size
        {
            return Err("Incorrect size for the original target package.".into());
        }
        let updater = Member::updater(&full, &mut io::sink()).map_err(|e| e.to_string())?;
        let staged = packages
            .join(format!("atd-updater-{}", target.version))
            .join("Update.exe");
        historical_programs.extend(layout.product(&staged, &updater, &trust.leaf_sha256)?);
        verified_target = Some(full);
        for entry in [
            &receipt,
            &path,
            &packages.join(target.sidecar("cat")),
            &packages.join(target.sidecar("trust.json")),
        ] {
            layout.remove_verified(entry)?;
        }
    }
    super::repair_tree::verify(&layout.scratch, previous.clone(), verified_target.as_ref())?;
    let old_updater =
        Member::updater(previous.clone(), &mut io::sink()).map_err(|e| e.to_string())?;
    let old_stub = Member::product(previous.clone(), "Atd_ExecutionStub.exe", &mut io::sink())
        .map_err(|e| e.to_string())?;
    historical_programs.extend(layout.product(&root.join("Update.exe"), &old_updater, pin)?);
    layout.product(&root.join("Atd.exe"), &old_stub, pin)?;
    let old_staged = packages
        .join(format!("atd-updater-{old}"))
        .join("Update.exe");
    if layout
        .dirs
        .iter()
        .any(|(dir, _)| Some(dir.as_path()) == old_staged.parent())
    {
        layout.product(&old_staged, &old_updater, pin)?;
    }
    let lock = packages.join(".velopack_lock");
    if let Some(file) = layout.files.get(&lock) {
        if file.metadata().map_err(|e| e.to_string())?.len() != 0 {
            return Err("Unknown Velopack lock data.".into());
        }
        layout.remove_verified(&lock)?;
    }
    let old_stem = format!("Atd-{old}-win-{}", policy::ARCH);
    let mut cached = false;
    let original = repair_source::original(previous.clone()).map_err(|e| e.to_string())?;
    let old_raw = packages.join(format!("Atd-{old}-full.nupkg"));
    let qualified = packages.join(format!("{old_stem}-full.nupkg"));
    for path in [&old_raw, &qualified] {
        if let Some(file) = layout.files.get(path) {
            repair_source::cached(previous.clone(), &original, file, path == &qualified)
                .map_err(|e| e.to_string())?;
            layout.remove_verified(path)?;
            cached = true;
        }
    }
    if target.is_none() && !cached {
        return Err("A cleared transaction requires the previous signed package cache.".into());
    }
    let prior_cat = packages.join(format!("{old_stem}.cat"));
    let prior_trust = packages.join(format!("{old_stem}.trust.json"));
    if layout.files.contains_key(&prior_cat) || layout.files.contains_key(&prior_trust) {
        let (raw, size) = original;
        let base = Asset {
            package_id: "Atd".into(),
            version: old.into(),
            kind: "Full".into(),
            file_name: format!("{old_stem}-full.nupkg"),
            sha256: raw.clone(),
            size,
        };
        let trust = package::metadata_cached(&packages, &base)?;
        trust.accepts(&base, pin, &raw, false)?;
        layout.remove_verified(&prior_cat)?;
        layout.remove_verified(&prior_trust)?;
    }
    super::repair_history::verify(&mut layout, &packages, old, &historical_programs)?;
    if !layout.files.is_empty() {
        return Err("The interrupted installation contains an unknown file.".into());
    }
    lost_registration::verify(root, &manifest, size, pin)
}
pub(super) struct Layout {
    pub(super) dirs: Vec<(PathBuf, File)>,
    pub(super) files: BTreeMap<PathBuf, File>,
    verified: Vec<File>,
    scratch: Vec<PathBuf>,
}
impl Layout {
    fn inspect(root: &Path, old: &str, target: Option<&Asset>) -> Result<Self, String> {
        let mut layout = Self {
            dirs: vec![],
            verified: vec![],
            scratch: vec![],
            files: BTreeMap::new(),
        };
        let packages = root.join("packages");
        let scratch = packages.join("VelopackTemp");
        let mut allowed = vec![
            packages.clone(),
            scratch.clone(),
            packages.join(format!("atd-updater-{old}")),
        ];
        if let Some(target) = target {
            allowed.push(packages.join(format!("atd-updater-{}", target.version)));
        }
        let mut visit = vec![root.to_owned()];
        while let Some(dir) = visit.pop() {
            let held = physical::directory(&dir)?;
            interrupted::streams(&dir)?;
            layout.dirs.push((dir.clone(), held));
            if dir.parent() == Some(scratch.as_path()) {
                layout.scratch.push(dir);
                continue;
            }
            for item in fs::read_dir(&dir).map_err(|e| e.to_string())? {
                let item = item.map_err(|e| e.to_string())?;
                let path = item.path();
                let info = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
                if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                    return Err("Redirected interrupted installation object.".into());
                }
                if info.is_dir() {
                    let historic = dir == packages
                        && item.file_name().to_str().is_some_and(|n| {
                            n.starts_with("atd-updater-")
                                && super::repair_history::version(n, old).is_some()
                        });
                    if !(allowed.contains(&path)
                        || historic
                        || (dir == scratch
                            && item
                                .file_name()
                                .to_str()
                                .is_some_and(repair_source::scratch)))
                    {
                        return Err(format!("Unexpected directory in failed update: {path:?}"));
                    }
                    visit.push(path);
                } else {
                    layout.files.insert(path.clone(), checked(&path)?);
                }
                if layout.files.len() + layout.dirs.len() + visit.len() > 4096 {
                    return Err("Unexpected number of interrupted installation entries.".into());
                }
            }
        }
        Ok(layout)
    }
    pub(super) fn remove_verified(&mut self, path: &Path) -> Result<(), String> {
        let file = self
            .files
            .remove(path)
            .ok_or_else(|| format!("Missing interrupted update evidence: {path:?}"))?;
        self.verified.push(file);
        Ok(())
    }
    pub(super) fn product(
        &mut self,
        path: &Path,
        expected: &Member,
        pin: &str,
    ) -> Result<Option<String>, String> {
        let file = self
            .files
            .get_mut(path)
            .ok_or_else(|| format!("Missing interrupted update member: {path:?}"))?;
        expected.verify(file).map_err(|e| e.to_string())?;
        authenticode::product(path, file, pin)?;
        // The exact package member and embedded signature already authenticate this
        // program. Only offer it as a legacy code reference if its certificate layout is known.
        let digest = if path.file_name().is_some_and(|n| n == "Update.exe") {
            super::pe_content::digest(file).ok()
        } else {
            None
        };
        self.remove_verified(path)?;
        Ok(digest)
    }
}

pub(super) fn checked(path: &Path) -> Result<File, String> {
    let file = authenticode::hold(path)?;
    physical::identity(path, &file, false)?;
    interrupted::streams(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: The physical file stays open throughout its identity and link-count checks.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|e| e.to_string())?;
    if info.nNumberOfLinks != 1 {
        return Err("Unexpected linked file in interrupted installation.".into());
    }
    Ok(file)
}
