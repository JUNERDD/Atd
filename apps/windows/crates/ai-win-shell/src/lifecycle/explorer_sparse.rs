use super::{explorer_classic, startup};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
};
use url::Url;
use windows::{
    ApplicationModel::Package,
    Foundation::{Metadata::ApiInformation, Uri},
    Management::Deployment::{AddPackageOptions, DeploymentResult, PackageManager},
    Win32::{
        Storage::Packaging::Appx::{AppxFactory, IAppxFactory},
        System::{
            Com::{CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, CoCreateInstance, CoTaskMemFree},
            WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
        },
        UI::Shell::{IExplorerCommand, SHCreateStreamOnFileEx},
    },
    core::{GUID, HSTRING, PWSTR},
};

const EXPLORER: GUID = if cfg!(debug_assertions) {
    GUID::from_u128(0x872d9514_14d4_417b_9cdf_32a319d16892)
} else {
    GUID::from_u128(0x3083fff9_d106_4869_85c7_1b93269c07a8)
};

fn modern_active(root: &Path) -> bool {
    if package_manager()
        .and_then(|manager| installed_at(&manager, root))
        .ok()
        .flatten()
        .is_none()
    {
        return false;
    }
    // SAFETY: Use COM's registered packaged surrogate to verify the actual command interface.
    unsafe { CoCreateInstance::<_, IExplorerCommand>(&EXPLORER, None, CLSCTX_LOCAL_SERVER) }.is_ok()
}

pub fn refresh() -> Result<bool, String> {
    let image = image()?;
    let root = image.parent().ok_or("Missing Atd install directory.")?;
    let modern = modern_active(root);
    explorer_classic::set(&image, !modern)?;
    Ok(modern)
}

pub fn command_line(args: &[OsString]) -> Option<Result<(), String>> {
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
        let image = image()?;
        let root = image.parent().ok_or("Missing Atd install directory.")?;
        match (command, &args[1..]) {
            ("--register-system-integration", [base, modern]) => {
                let deployed = register(root, Path::new(base), Some(Path::new(modern)));
                let menu = refresh();
                deployed.and(menu.map(|_| ()))
            }
            ("--register-system-integration", [base]) => {
                let deployed = register(root, Path::new(base), None);
                let menu = refresh();
                deployed.and(menu.map(|_| ()))
            }
            ("--register-system-integration", []) => refresh().map(|_| ()),
            ("--unregister-system-integration", []) => {
                explorer_classic::set(&image, false)?;
                startup::set(false)?;
                if identity().is_ok() {
                    let manager = package_manager()?;
                    if let Some(package) = installed_at(&manager, root)? {
                        let full = package
                            .Id()
                            .and_then(|id| id.FullName())
                            .map_err(|e| e.to_string())?;
                        deployment(manager.RemovePackageAsync(&full).and_then(|op| op.join()))?;
                        if installed_at(&manager, root)?.is_some() {
                            return Err("Windows still reports a registered Atd package.".into());
                        }
                    }
                }
                Ok(())
            }
            ("--probe-system-integration", []) => {
                let package = package_manager()
                    .and_then(|manager| installed_at(&manager, root))
                    .ok()
                    .flatten();
                println!(
                    "{}",
                    serde_json::json!({
                    "baseRegistered": package.is_some(),
                    "packageFullName": package.as_ref().and_then(|p| p.Id().and_then(|id| id.FullName()).ok()).map(|name| name.to_string_lossy()),
                    "externalRoot": package.as_ref().and_then(|p| p.EffectiveExternalPath().ok()).map(|path| path.to_string_lossy()),
                    "modernExplorer": modern_active(root),
                    })
                );
                Ok(())
            }
            _ => Err("Invalid system integration command arguments.".into()),
        }
    })())
}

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

fn identity() -> Result<(&'static str, &'static str), String> {
    option_env!("ATD_WINDOWS_PACKAGE_NAME")
        .zip(option_env!("ATD_WINDOWS_PACKAGE_PUBLISHER"))
        .ok_or_else(|| "This build has no MSIX identity.".into())
}

fn package_manager() -> Result<PackageManager, String> {
    PackageManager::new().map_err(|e| e.to_string())
}

fn installed_at(manager: &PackageManager, path: &Path) -> Result<Option<Package>, String> {
    let (name, publisher) = identity()?;
    let canonical = path.canonicalize().map_err(|e| e.to_string())?;
    let packages = manager
        .FindPackagesByUserSecurityIdNamePublisher(
            &HSTRING::new(),
            &HSTRING::from(name),
            &HSTRING::from(publisher),
        )
        .map_err(|e| e.to_string())?;
    for package in packages {
        let folder = package
            .EffectiveExternalPath()
            .ok()
            .and_then(|path| PathBuf::from(path.to_os_string()).canonicalize().ok());
        if folder.as_ref() == Some(&canonical) {
            return Ok(Some(package));
        }
        return Err(
            "The Atd package identity is already registered from another install directory.".into(),
        );
    }
    Ok(None)
}

fn register(path: &Path, base: &Path, modern: Option<&Path>) -> Result<(), String> {
    if !ApiInformation::IsPropertyPresent(
        &HSTRING::from("Windows.Management.Deployment.AddPackageOptions"),
        &HSTRING::from("ExternalLocationUri"),
    )
    .unwrap_or(false)
    {
        return Err(
            "This Windows installation cannot register an external-location package.".into(),
        );
    }
    let manager = package_manager()?;
    let prior = installed_at(&manager, path)?;
    let base_name = archive_id(base)?;
    if let Some(modern) = modern {
        match archive_id(modern)
            .and_then(|name| deploy(&manager, path, prior.as_ref(), modern, &name))
        {
            Ok(()) => return Ok(()),
            Err(error) => eprintln!("Atd modern Explorer registration: {error}"),
        }
    }
    // A failed newer package leaves the existing registration available; compare its identity
    // again before attempting the signed base package.
    if modern_active(path) {
        return Ok(());
    }
    deploy(
        &manager,
        path,
        installed_at(&manager, path)?.as_ref(),
        base,
        &base_name,
    )
}

fn deploy(
    manager: &PackageManager,
    root: &Path,
    previous: Option<&Package>,
    archive: &Path,
    full_name: &str,
) -> Result<(), String> {
    if previous
        .and_then(|package| package.Id().ok())
        .and_then(|id| id.FullName().ok())
        .is_some_and(|name| name == full_name)
    {
        return Ok(());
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
    let actual = installed_at(manager, root)?
        .and_then(|package| package.Id().ok())
        .and_then(|id| id.FullName().ok());
    if actual.is_none_or(|name| name != full_name) {
        return Err("Windows did not register the expected external-location package.".into());
    }
    Ok(())
}

fn archive_id(archive: &Path) -> Result<String, String> {
    if !atd_explorer_ext::handoff::absolute_selection(archive)
        || !archive
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("msix"))
    {
        return Err("Use an absolute path to a signed Atd MSIX.".into());
    }
    let (expected_name, expected_publisher) = identity()?;
    // SAFETY: The registration command owns its apartment. Opening a package stream only reads
    // metadata. PackageManager separately validates the MSIX signature during deployment.
    unsafe {
        let factory: IAppxFactory = CoCreateInstance(&AppxFactory, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| e.to_string())?;
        let stream =
            SHCreateStreamOnFileEx(&HSTRING::from(archive.as_os_str()), 0x20, 0, false, None)
                .map_err(|e| e.to_string())?;
        let id = factory
            .CreatePackageReader(&stream)
            .and_then(|reader| reader.GetManifest())
            .and_then(|manifest| manifest.GetPackageId())
            .map_err(|e| e.to_string())?;
        let name = read_id(id.GetName())?;
        let publisher = read_id(id.GetPublisher())?;
        if name != expected_name || publisher != expected_publisher {
            return Err(
                "The MSIX publisher or package profile does not match this Atd executable.".into(),
            );
        }
        read_id(id.GetPackageFullName())
    }
}

fn read_id(text: windows::core::Result<PWSTR>) -> Result<String, String> {
    let text = text.map_err(|e| e.to_string())?;
    // SAFETY: Appx manifest string getters return a caller-owned CoTaskMem string.
    unsafe {
        let value = text.to_string().map_err(|e| e.to_string());
        CoTaskMemFree(Some(text.as_ptr().cast()));
        value
    }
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
