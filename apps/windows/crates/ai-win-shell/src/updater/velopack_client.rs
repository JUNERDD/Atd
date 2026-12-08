use super::{
    delta::{self, Failure},
    download::Download,
    package,
    policy::{ARCH, Asset, upgrade, version},
};
use super::{handoff, prepared::Prepared};
use atd_install::authenticode::{hold, product, product_online};
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;
use velopack::locator::{self, LocationContext, VelopackLocator};

#[derive(Clone)]
pub struct Client {
    root: PathBuf,
    current: String,
}
pub enum Phase {
    Download(String, Option<u8>),
    Preparing(String),
    Verified {
        version: String,
        downloaded: String,
        canonicalized: bool,
    },
}

impl Client {
    pub fn installed() -> Result<Self, String> {
        if cfg!(debug_assertions) {
            return Err("Debug builds have no release updater.".into());
        }
        let locate = locator::auto_locate_app_manifest(LocationContext::FromCurrentExe)
            .map_err(|e| e.to_string())?;
        let current = env!("ATD_APP_VERSION");
        let root = locate
            .get_root_dir()
            .canonicalize()
            .map_err(|e| e.to_string())?;
        let exe = std::env::current_exe()
            .and_then(|p| p.canonicalize())
            .map_err(|e| e.to_string())?;
        if locate.get_manifest_id() != "Atd"
            || locate
                .get_current_bin_dir()
                .join("Atd.exe")
                .canonicalize()
                .ok()
                != Some(exe)
            || locate.get_manifest_channel() != format!("win-{ARCH}")
            || locate.get_manifest_version_full_string() != current
            || locate.get_is_portable()
            || locate.get_is_msi_install()
        {
            return Err(
                "The installed Atd release identity or channel does not match this executable."
                    .into(),
            );
        }
        Ok(Self {
            root,
            current: current.into(),
        })
    }
    fn packages(&self) -> PathBuf {
        self.root.join("packages")
    }
    fn locator(&self) -> Result<VelopackLocator, String> {
        VelopackLocator::new(&locator::create_config_from_root_dir(&self.root))
            .map_err(|e| e.to_string())
    }
    pub fn recover(&self) -> Result<Option<Asset>, String> {
        let dir = self.packages();
        let receipt = dir.join("atd-pending.json");
        match File::open(receipt) {
            Ok(file) => {
                let asset: Asset =
                    serde_json::from_reader(file.take(128 * 1024)).map_err(|e| e.to_string())?;
                asset.check()?;
                if asset.kind != "Full" {
                    return Err("Only a full package can be recovered.".into());
                }
                if !upgrade(&self.current, &asset.version)? {
                    return Ok(None);
                }
                package::verify(&dir, &asset, &dir.join(&asset.file_name), true)?;
                Ok(Some(asset))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    pub fn check(
        &self,
        download: &Download,
        mut phase: impl FnMut(Phase),
    ) -> Result<Option<Asset>, String> {
        let feed = download.feed()?;
        let Some(asset) = feed
            .iter()
            .filter(|a| a.kind == "Full" && upgrade(&self.current, &a.version) == Ok(true))
            .max_by_key(|a| version(&a.version).ok())
        else {
            return Ok(None);
        };
        let locator = self.locator()?;
        let _lock = locator
            .try_get_exclusive_lock()
            .map_err(|e| e.to_string())?;
        let dir = self.packages();
        let staging = tempfile::tempdir_in(&dir).map_err(|e| e.to_string())?;
        let stage = staging.path();
        let _directories = handoff::directories(stage)?;
        let full = stage.join(&asset.file_name);
        download.evidence(stage, asset)?;
        let trust = package::metadata(stage, asset)?;
        let delta = feed
            .iter()
            .find(|a| a.kind == "Delta" && a.version == asset.version);
        let base = self.base_path()?;
        phase(Phase::Download(asset.version.clone(), None));
        let rebuilt = if let (Some(delta), Some(base), Some(prior)) =
            (delta, base, trust.delta_base_version.as_deref())
            && prior == self.current
        {
            delta::rebuilt((|| -> Result<(), Failure> {
                fetch(download, stage, delta, &mut phase)?;
                let delta_path = stage.join(&delta.file_name);
                let _held_delta = package::verify(stage, delta, &delta_path, false)?;
                let held_base = self.verify_base(download, stage, &base)?;
                phase(Phase::Preparing(asset.version.clone()));
                let raw = stage.join("reconstructed.nupkg");
                self.patch(download, &held_base, &base, &delta_path, &raw)?;
                super::canonical::write(&raw, &full).map_err(|e| e.to_string())?;
                Ok(())
            })())?
        } else {
            false
        };
        if !rebuilt {
            download.running()?;
            fetch(download, stage, asset, &mut phase)?;
            phase(Phase::Preparing(asset.version.clone()));
        }
        package::verify(stage, asset, &full, rebuilt)?;
        download.running()?;
        for name in [
            asset.sidecar("trust.json"),
            asset.sidecar("cat"),
            asset.file_name.clone(),
        ] {
            replace(&stage.join(&name), &dir.join(name))?;
        }
        package::verify(&dir, asset, &dir.join(&asset.file_name), rebuilt)?;
        let receipt = NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
        serde_json::to_writer(&receipt, asset).map_err(|e| e.to_string())?;
        receipt
            .persist(dir.join("atd-pending.json"))
            .map_err(|e| e.to_string())?;
        phase(Phase::Verified {
            version: asset.version.clone(),
            downloaded: if rebuilt {
                delta
                    .ok_or("Missing reconstructed delta.")?
                    .file_name
                    .clone()
            } else {
                asset.file_name.clone()
            },
            canonicalized: rebuilt,
        });
        Ok(Some(asset.clone()))
    }
    fn base_path(&self) -> Result<Option<PathBuf>, String> {
        for name in [
            format!("Atd-{}-win-{ARCH}-full.nupkg", self.current),
            format!("Atd-{}-full.nupkg", self.current),
        ] {
            let path = self.packages().join(name);
            if path.try_exists().map_err(|e| e.to_string())? {
                return Ok(Some(path));
            }
        }
        Ok(None)
    }
    fn verify_base(&self, download: &Download, stage: &Path, path: &Path) -> Result<File, Failure> {
        let mut base = Asset {
            package_id: "Atd".into(),
            version: self.current.clone(),
            kind: "Full".into(),
            file_name: format!("Atd-{}-win-{ARCH}-full.nupkg", self.current),
            sha256: String::new(),
            size: fs::metadata(path).map_err(|e| e.to_string())?.len(),
        };
        delta::authenticated_base(download.evidence(stage, &base), || {
            let metadata = package::metadata(stage, &base)?;
            base.sha256 = metadata
                .packages
                .get(&base.file_name)
                .and_then(|s| s.first())
                .ok_or("Missing signed base digest.")?
                .clone();
            package::verify(stage, &base, path, true)
        })
    }
    fn patch(
        &self,
        download: &Download,
        verified_base: &File,
        base: &Path,
        delta: &Path,
        full: &Path,
    ) -> Result<(), Failure> {
        let update = self.root.join("Update.exe");
        let mut held = hold(&update)?;
        let expected = super::member::Member::updater(verified_base, &mut std::io::sink())
            .map_err(|e| e.to_string())?;
        expected.verify(&mut held).map_err(|e| e.to_string())?;
        handoff::identity(&update, &held, false)?;
        product(
            &update,
            &held,
            option_env!("ATD_WINDOWS_PUBLISHER_SHA256")
                .ok_or("Missing installed updater signer.")?,
        )?;
        let mut child = Command::new(update)
            .arg("patch")
            .arg("--old")
            .arg(base)
            .arg("--delta")
            .arg(delta)
            .arg("--output")
            .arg(full)
            .stdin(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let deadline = Instant::now() + Duration::from_secs(300);
        loop {
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                return if status.success() {
                    Ok(())
                } else {
                    Err(Failure::Unavailable(format!(
                        "The authenticated Velopack patch tool exited with {status}."
                    )))
                };
            }
            if Instant::now() >= deadline || download.running().is_err() {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Update reconstruction cancelled or timed out.".into());
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
    pub fn prepare(&self, asset: Asset) -> Result<Prepared, String> {
        let dir = self.packages();
        let _lock = self
            .locator()?
            .try_get_exclusive_lock()
            .map_err(|e| e.to_string())?;
        let mut held = handoff::directories(&dir)?;
        if !upgrade(&self.current, &asset.version)? || asset.kind != "Full" {
            return Err("Expected a newer full package.".into());
        }
        let path = dir.join(&asset.file_name);
        let file = package::verify(&dir, &asset, &path, true)?;
        handoff::identity(&path, &file, false)?;
        // Start the authenticated updater *from the new package*. Velopack synchronizes
        // this tool to root/Update.exe after switching versions. The current copy stays
        // intact on cancellation and can still reconstruct the next retry.
        let tool_dir = dir.join(format!("atd-updater-{}", asset.version));
        fs::create_dir_all(&tool_dir).map_err(|e| e.to_string())?;
        held.push(handoff::directory(&tool_dir)?);
        let tool = tool_dir.join("Update.exe");
        let mut copy = NamedTempFile::new_in(&tool_dir).map_err(|e| e.to_string())?;
        let expected =
            super::member::Member::updater(&file, &mut copy).map_err(|e| e.to_string())?;
        copy.persist(&tool).map_err(|e| e.to_string())?;
        let mut binary = hold(&tool)?;
        expected.verify(&mut binary).map_err(|e| e.to_string())?;
        handoff::identity(&tool, &binary, false)?;
        let leaf = package::metadata(&dir, &asset)?.leaf_sha256;
        product_online(&tool, &binary, &leaf)?;
        super::managed_probe::check(&tool, &binary)?;
        held.push(binary);
        held.push(file);
        Ok(Prepared {
            version: asset.version,
            leaf,
            root: self.root.clone(),
            package: path,
            tool,
            handles: held,
        })
    }
}
fn replace(source: &Path, destination: &Path) -> Result<(), String> {
    let mut temp = NamedTempFile::new_in(destination.parent().ok_or("Missing package directory.")?)
        .map_err(|e| e.to_string())?;
    std::io::copy(&mut hold(source)?, &mut temp).map_err(|e| e.to_string())?;
    temp.persist(destination).map_err(|e| e.to_string())?;
    Ok(())
}

fn fetch(
    download: &Download,
    stage: &Path,
    asset: &Asset,
    phase: &mut impl FnMut(Phase),
) -> Result<(), Failure> {
    let mut last = None;
    download.asset(stage, asset, |received| {
        let percent = Some(((100 * received) / asset.size).min(100) as u8);
        if percent != last {
            phase(Phase::Download(asset.version.clone(), percent));
            last = percent;
        }
    })
}
