#[path = "explorer_sparse/manifest.rs"]
mod manifest;

#[cfg(feature = "win11-widgets-board")]
pub use manifest::board_provider_declared;

use super::{
    explorer_classic,
    explorer_policy::{self, Identity, Kind},
    startup,
};
use std::{
    ffi::OsString,
    fs::{File, OpenOptions, TryLockError},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use url::Url;
use windows::{
    Foundation::{Metadata::ApiInformation, Uri},
    Management::Deployment::{AddPackageOptions, DeploymentResult, PackageManager},
    Win32::{
        System::{
            Com::{CLSCTX_LOCAL_SERVER, CoCreateInstance},
            WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
        },
        UI::Shell::IExplorerCommand,
    },
    core::{GUID, HSTRING},
};

fn package_name() -> &'static str {
    if cfg!(debug_assertions) {
        "com.junerdd.ai.dev"
    } else {
        "com.junerdd.ai"
    }
}

fn registration_lock() -> Result<File, String> {
    // Serialize Atd's own menu and package mutations across roots for this user and profile.
    let path = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Missing LOCALAPPDATA.")?)
        .join(package_name());
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path.join("explorer-registration.lock"))
        .map_err(|e| format!("Cannot open the Atd Explorer registration lock: {e}"))?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(lock),
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(50))
            }
            Err(error) => {
                return Err(format!(
                    "Cannot acquire the Atd Explorer registration lock: {error}"
                ));
            }
        }
    }
}

fn activate_modern() -> Result<(), String> {
    const EXPLORER: GUID = GUID::from_u128(if cfg!(debug_assertions) {
        0x872d9514_14d4_417b_9cdf_32a319d16892
    } else {
        0x3083fff9_d106_4869_85c7_1b93269c07a8
    });
    // SAFETY: Use COM's registered packaged surrogate to verify the actual command interface.
    unsafe { CoCreateInstance::<_, IExplorerCommand>(&EXPLORER, None, CLSCTX_LOCAL_SERVER) }
        .map(|_| ())
        .map_err(|e| format!("Could not activate the registered Atd Explorer command: {e}"))
}

pub fn refresh() -> Result<bool, String> {
    let image = image()?;
    let root = image.parent().ok_or("Missing Atd install directory.")?;
    let _lock = registration_lock()?;
    refresh_at(&image, root)
}

fn refresh_at(image: &Path, root: &Path) -> Result<bool, String> {
    let observed = package_manager().and_then(|manager| installed_at(&manager, root));
    let classic = explorer_policy::classic_menu(
        observed.map(|package| package.map(|package| package.identity.kind)),
        activate_modern,
    )?;
    explorer_classic::set(image, classic)?;
    Ok(!classic)
}

pub fn command_line(args: &[OsString]) -> Option<Result<(), String>> {
    command_line_for(args, image())
}

pub fn command_line_for(
    args: &[OsString],
    image: Result<PathBuf, String>,
) -> Option<Result<(), String>> {
    let command = args.first()?.to_str()?;
    if !matches!(
        command,
        "--register-system-integration"
            | "--unregister-system-integration"
            | "--probe-system-integration"
    ) {
        return None;
    }
    Some((|| {
        let _apartment = DeploymentApartment::open()?;
        let image = image?;
        let root = image.parent().ok_or("Missing Atd install directory.")?;
        let _lock = registration_lock()?;
        match (command, &args[1..]) {
            ("--register-system-integration", [base, tail @ ..]) if tail.len() <= 1 => {
                let deployed = register(root, Path::new(base), tail.first().map(Path::new));
                let menu = refresh_at(&image, root).map(|_| ());
                match (deployed, menu) {
                    (Err(deploy), Err(menu)) => {
                        Err(format!("{deploy} Menu reconciliation: {menu}"))
                    }
                    (result, menu) => result.and(menu),
                }
            }
            ("--register-system-integration", []) => refresh_at(&image, root).map(|_| ()),
            ("--unregister-system-integration", []) => {
                let manager = package_manager()?;
                if let Some(package) = installed_at(&manager, root)? {
                    let full = HSTRING::from(package.identity.full_name.as_str());
                    deployment(manager.RemovePackageAsync(&full).and_then(|op| op.join()))?;
                    if installed_at(&manager, root)?.is_some() {
                        return Err("Windows still reports a registered Atd package.".into());
                    }
                }
                explorer_classic::set(&image, false)?;
                startup::remove_owned(&image)
            }
            ("--probe-system-integration", []) => {
                let package = installed_at(&package_manager()?, root)?;
                let classic = explorer_policy::classic_menu(
                    Ok(package.as_ref().map(|package| package.identity.kind)),
                    activate_modern,
                )?;
                println!(
                    "{}",
                    serde_json::json!({
                        "baseRegistered": package.is_some(),
                        "packageFullName": package.as_ref().map(|p| &p.identity.full_name),
                        "externalRoot": package.as_ref().map(|p| &p.root),
                        "modernExplorer": !classic,
                    })
                );
                Ok(())
            }
            _ => Err("Invalid system integration command arguments.".into()),
        }
    })())
}

#[path = "../updater/observed.rs"]
mod observed;
pub use observed::confirm_target;
pub fn image() -> Result<PathBuf, String> {
    std::env::current_exe()
        .and_then(|exe| {
            if exe
                .file_name()
                .is_some_and(|name| name.eq_ignore_ascii_case("Atd.exe"))
            {
                Ok(exe)
            } else {
                Err(std::io::Error::other(
                    "System integration requires the staged Atd.exe.",
                ))
            }
        })
        .map_err(|error| error.to_string())
}

#[derive(Debug)]
pub struct DeploymentApartment;
impl DeploymentApartment {
    pub fn open() -> Result<Self, String> {
        // SAFETY: Deployment runs separately on a thread with no existing COM apartment.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|e| e.to_string())?;
        Ok(Self)
    }
}
impl Drop for DeploymentApartment {
    fn drop(&mut self) {
        // SAFETY: Pairs with a successful RoInitialize on the owning thread.
        unsafe { RoUninitialize() };
    }
}

#[derive(Debug)]
struct Installed {
    identity: Identity,
    root: PathBuf,
}

fn package_manager() -> Result<PackageManager, String> {
    PackageManager::new().map_err(|e| format!("Cannot open the Windows PackageManager: {e}"))
}

fn installed_at(manager: &PackageManager, path: &Path) -> Result<Option<Installed>, String> {
    observe(manager, path).map_err(|e| format!("Cannot verify the registered Atd package: {e}"))
}

fn observe(manager: &PackageManager, path: &Path) -> Result<Option<Installed>, String> {
    let canonical = path.canonicalize().map_err(|e| e.to_string())?;
    let packages = manager
        .FindPackagesByUserSecurityId(&HSTRING::new())
        .and_then(|packages| packages.First())
        .map_err(|e| e.to_string())?;
    let mut installed = None;
    let mut more = packages.HasCurrent().map_err(|e| e.to_string())?;
    while more {
        let package = packages.Current().map_err(|e| e.to_string())?;
        let id = package.Id().map_err(|e| e.to_string())?;
        if id.Name().map_err(|e| e.to_string())? == package_name() {
            if installed.is_some() {
                return Err("More than one package has the Atd profile name.".into());
            }
            let publisher = id.Publisher().map_err(|e| e.to_string())?;
            let external = package.EffectiveExternalPath().map_err(|e| e.to_string())?;
            let root = PathBuf::from(external.to_os_string());
            explorer_policy::require_owner(
                &publisher.to_string_lossy(),
                option_env!("ATD_WINDOWS_PACKAGE_PUBLISHER"),
                &root,
                &canonical,
                Path::canonicalize,
            )?;
            let full_name = id.FullName().map_err(|e| e.to_string())?.to_string_lossy();
            let version = id.Version().map_err(|e| e.to_string())?;
            let package_path = package.InstalledPath().map_err(|e| e.to_string())?;
            let kind = manifest::installed_kind(Path::new(&package_path.to_os_string()))?;
            installed = Some(Installed {
                identity: Identity {
                    full_name,
                    version: [
                        version.Major,
                        version.Minor,
                        version.Build,
                        version.Revision,
                    ],
                    kind,
                },
                root,
            });
        }
        more = packages.MoveNext().map_err(|e| e.to_string())?;
    }
    Ok(installed)
}

fn register(path: &Path, base: &Path, modern: Option<&Path>) -> Result<(), String> {
    let (_held_base, base_identity) = manifest::archive(base, Kind::Base)?;
    let manager = package_manager()?;
    let mut prior = installed_at(&manager, path)?;
    if let Some(modern) = modern {
        let result =
            manifest::archive(modern, Kind::Modern).and_then(|(_held_modern, requested)| {
                explorer_policy::require_paired_variants(&base_identity, &requested)?;
                deploy(&manager, path, prior.as_ref(), modern, &requested)
            });
        if let Err(error) = result {
            eprintln!("Atd modern Explorer registration: {error}");
            let observed = installed_at(&manager, path);
            explorer_policy::after_modern_failure(
                observed
                    .as_ref()
                    .map(|package| package.as_ref().map(|package| &package.identity))
                    .map_err(Clone::clone),
                error,
            )?;
            prior = observed?;
        } else {
            return Ok(());
        }
    }
    deploy(&manager, path, prior.as_ref(), base, &base_identity)
}

fn deploy(
    manager: &PackageManager,
    root: &Path,
    previous: Option<&Installed>,
    archive: &Path,
    requested: &Identity,
) -> Result<(), String> {
    if !explorer_policy::can_deploy(previous.map(|package| &package.identity), requested)? {
        return Ok(());
    }
    if !ApiInformation::IsPropertyPresent(
        &HSTRING::from("Windows.Management.Deployment.AddPackageOptions"),
        &HSTRING::from("ExternalLocationUri"),
    )
    .map_err(|e| e.to_string())?
    {
        return Err(
            "This Windows installation cannot register an external-location package.".into(),
        );
    }
    let options = AddPackageOptions::new().map_err(|e| e.to_string())?;
    options
        .SetExternalLocationUri(&file_uri(root, true)?)
        .map_err(|e| e.to_string())?;
    let uri = file_uri(archive, false)?;
    deployment(
        manager
            .AddPackageByUriAsync(&uri, &options)
            .and_then(|op| op.join()),
    )?;
    let actual = installed_at(manager, root)?;
    explorer_policy::confirm(actual.as_ref().map(|package| &package.identity), requested)
}

fn file_uri(path: &Path, directory: bool) -> Result<Uri, String> {
    let url = if directory {
        Url::from_directory_path(path)
    } else {
        Url::from_file_path(path)
    }
    .map_err(|_| "Invalid local package path.")?;
    Uri::CreateUri(&HSTRING::from(url.as_str())).map_err(|e| e.to_string())
}

fn deployment(result: windows::core::Result<DeploymentResult>) -> Result<(), String> {
    let result = result.map_err(|e| e.to_string())?;
    result
        .ExtendedErrorCode()
        .and_then(|code| code.ok())
        .map_err(|error| {
            let text = result
                .ErrorText()
                .map(|text| text.to_string_lossy())
                .unwrap_or_default();
            format!("{error}: {text}")
        })
}
