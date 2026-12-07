use std::{
    ffi::{OsStr, OsString},
    io,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
};

use windows::{
    Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, RPC_E_CHANGED_MODE, WIN32_ERROR},
        Storage::Packaging::Appx::{
            AppxFactory, GetApplicationUserModelId, GetPackageFamilyName, GetPackageFullName,
            GetPackagePathByFullName, IAppxFactory, IAppxManifestReader,
        },
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
            CoTaskMemFree, CoUninitialize, IStream, STGM_READ, STGM_SHARE_DENY_WRITE,
            STREAM_SEEK_SET,
        },
        UI::Shell::SHCreateStreamOnFileEx,
    },
    core::{HSTRING, PWSTR, w},
};

use super::{
    BrowserIdentity, HeldProcess, denied, file_name, hold_image, io_error, same_name,
    trusted_signer, verified_browser,
};

const FAMILY: &str = "TheBrowserCompany.Arc_ttt1ap7aakyb4";
const AUMID: &str = "TheBrowserCompany.Arc_ttt1ap7aakyb4!Arc";
const EXE: &str = "Arc.exe";
const PUBLISHER: &str = "THE BROWSER COMPANY OF NEW YORK INC.";

pub trait VerifiedBrowserExt {
    fn verified_browser(&self) -> io::Result<BrowserIdentity>;
}

impl VerifiedBrowserExt for HeldProcess {
    fn verified_browser(&self) -> io::Result<BrowserIdentity> {
        verified_browser_process(self)
    }
}

pub fn verified_browser_process(process: &HeldProcess) -> io::Result<BrowserIdentity> {
    process.ensure_live()?;
    let identity = if process
        .path
        .file_name()
        .is_some_and(|name| same_name(name, OsStr::new(EXE)))
    {
        verified_arc(process)?
    } else {
        verified_browser(&process.file, &process.path)?
    };
    process.ensure_live()?;
    Ok(identity)
}

fn verified_arc(process: &HeldProcess) -> io::Result<BrowserIdentity> {
    let handle = process.raw_handle();
    // SAFETY: All queries use the live retained process and bounded UTF-16 buffers.
    let (full_name, path) = unsafe {
        let family = text(|size, name| GetPackageFamilyName(handle, size, name))?;
        let application = text(|size, name| GetApplicationUserModelId(handle, size, name))?;
        if family != OsStr::new(FAMILY) || application != OsStr::new(AUMID) {
            return Err(denied());
        }
        let full_name = text(|size, name| GetPackageFullName(handle, size, name))?;
        let query = HSTRING::from(&full_name);
        let path = text(|size, name| GetPackagePathByFullName(&query, size, name))?;
        (full_name, PathBuf::from(path))
    };
    if !path.is_absolute() {
        return Err(denied());
    }
    let expected = path.join(EXE);
    let file = hold_image(&expected)?;
    if !same_name(&file_name(&process.file)?, &file_name(&file)?) {
        return Err(denied());
    }
    let signer = trusted_signer(&process.file, &expected)?;
    if signer.organization != PUBLISHER {
        return Err(denied());
    }
    check_registered_application(&path, &full_name, &signer.fingerprint)?;
    Ok(BrowserIdentity {
        vendor: "arc",
        label: "Arc",
        fingerprint: signer.fingerprint,
    })
}

fn text(mut read: impl FnMut(&mut u32, Option<PWSTR>) -> WIN32_ERROR) -> io::Result<OsString> {
    let mut len = 0;
    if read(&mut len, None) != ERROR_INSUFFICIENT_BUFFER || !(2..=32_767).contains(&len) {
        return Err(denied());
    }
    let mut buffer = vec![0u16; len as usize];
    read(&mut len, Some(PWSTR(buffer.as_mut_ptr())))
        .ok()
        .map_err(io_error)?;
    let value = buffer.get(..len as usize).ok_or_else(denied)?;
    let (last, body) = value.split_last().ok_or_else(denied)?;
    if *last != 0 || body.is_empty() || body.contains(&0) {
        return Err(denied());
    }
    Ok(OsString::from_wide(body))
}

fn check_registered_application(
    package: &Path,
    full_name: &OsStr,
    fingerprint: &str,
) -> io::Result<()> {
    let signature = package.join("AppxSignature.p7x");
    let signature_file = hold_image(&signature)?;
    super::super::signer::appx_signature_matches(&signature_file, fingerprint)?;
    let signature = HSTRING::from(signature.as_os_str());
    let manifest_path = package.join("AppxManifest.xml");
    let _manifest_file = hold_image(&manifest_path)?;
    let _apartment = Apartment::enter()?;

    // SAFETY: The package's signature, manifest and actual executable are held read-only.
    // The Appx service validates the signed block map and checks both files against it.
    unsafe {
        let factory: IAppxFactory =
            CoCreateInstance(&AppxFactory, None, CLSCTX_INPROC_SERVER).map_err(io_error)?;
        let map = stream(&package.join("AppxBlockMap.xml"))?;
        let blocks = factory
            .CreateValidatedBlockMapReader(&map, &signature)
            .map_err(io_error)?;
        let manifest = stream(&manifest_path)?;
        let image = stream(&package.join(EXE))?;
        if !blocks
            .GetFile(w!("Arc.exe"))
            .and_then(|entry| entry.ValidateFileHash(&image))
            .map_err(io_error)?
            .as_bool()
            || !blocks
                .GetFile(w!("AppxManifest.xml"))
                .and_then(|entry| entry.ValidateFileHash(&manifest))
                .map_err(io_error)?
                .as_bool()
        {
            return Err(denied());
        }
        manifest.Seek(0, STREAM_SEEK_SET, None).map_err(io_error)?;
        let manifest = factory.CreateManifestReader(&manifest).map_err(io_error)?;
        matches_application(&manifest, full_name)
    }
}

fn matches_application(manifest: &IAppxManifestReader, full_name: &OsStr) -> io::Result<()> {
    // SAFETY: These objects come from a validated manifest and the task-allocated strings
    // returned by Appx are copied before they are freed.
    unsafe {
        let package = manifest.GetPackageId().map_err(io_error)?;
        if owned_string(package.GetPackageFullName().map_err(io_error)?) != full_name {
            return Err(denied());
        }
        let applications = manifest.GetApplications().map_err(io_error)?;
        for _ in 0..64 {
            if !applications.GetHasCurrent().map_err(io_error)?.as_bool() {
                break;
            }
            let app = applications.GetCurrent().map_err(io_error)?;
            let aumid = owned_string(app.GetAppUserModelId().map_err(io_error)?);
            if aumid == OsStr::new(AUMID) {
                let executable =
                    owned_string(app.GetStringValue(w!("Executable")).map_err(io_error)?);
                let entry = owned_string(app.GetStringValue(w!("EntryPoint")).map_err(io_error)?);
                if same_name(&executable, OsStr::new(EXE))
                    && entry == OsStr::new("Windows.FullTrustApplication")
                {
                    return Ok(());
                }
                break;
            }
            if !applications.MoveNext().map_err(io_error)?.as_bool() {
                break;
            }
        }
    }
    Err(denied())
}

fn stream(path: &Path) -> io::Result<IStream> {
    let path = HSTRING::from(path.as_os_str());
    // SAFETY: Open the existing path without create access. The path lives through the call.
    unsafe {
        SHCreateStreamOnFileEx(&path, (STGM_READ | STGM_SHARE_DENY_WRITE).0, 0, false, None)
            .map_err(io_error)
    }
}

// SAFETY: Caller must pass null or a NUL-terminated CoTaskMem-allocated wide string to free.
unsafe fn owned_string(ptr: PWSTR) -> OsString {
    // SAFETY: Callers supply a CoTaskMem-allocated string returned by Appx.
    unsafe {
        if ptr.is_null() {
            return OsString::new();
        }
        let value = OsString::from_wide(ptr.as_wide());
        CoTaskMemFree(Some(ptr.0.cast()));
        value
    }
}

struct Apartment(bool);

impl Apartment {
    fn enter() -> io::Result<Self> {
        // SAFETY: Balance COM initialization for this thread, including S_FALSE.
        let result = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if result == RPC_E_CHANGED_MODE {
            return Ok(Self(false));
        }
        result.ok().map_err(io_error)?;
        Ok(Self(true))
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: This guard is local to the thread that initialized COM.
            unsafe { CoUninitialize() };
        }
    }
}
