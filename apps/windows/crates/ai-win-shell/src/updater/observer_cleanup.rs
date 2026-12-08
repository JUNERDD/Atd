// Keep the small, user-readable transaction result. Remove only the exact signed observer
// that produced it, after its process exits. A subsequent target-version neutral can retry.
use super::{authenticode, member::Member, package, physical, policy::Asset};
use std::{
    fs::OpenOptions,
    io::{self, Read},
    os::windows::{
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    process::{Command, Stdio},
};
use windows::Win32::{
    Foundation::{HANDLE, HANDLE_FLAG_INHERIT, SetHandleInformation, WAIT_OBJECT_0},
    Storage::FileSystem::*,
    System::Threading::*,
};

pub(super) fn constrain_stdio() -> Result<(), String> {
    let handles = [
        io::stdin().as_raw_handle(),
        io::stdout().as_raw_handle(),
        io::stderr().as_raw_handle(),
    ];
    for h in handles {
        // SAFETY: Each handle belongs to the explicit standard-handle list received at startup.
        unsafe { SetHandleInformation(HANDLE(h), HANDLE_FLAG_INHERIT.0, Default::default()) }
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(super) fn schedule(result: &Path) -> Result<(), String> {
    let current = physical::expected_root()?.join("current");
    let _root = physical::directories(&current)?;
    let cleanup = current.join("atd-install-integration.exe");
    let executable = authenticode::hold(&cleanup)?;
    physical::identity(&cleanup, &executable, false)?;
    authenticode::embedded(&cleanup, &executable)?.release_profile()?;
    // SAFETY: Give the cleanup worker only query and synchronization rights to this exact process.
    let owner = unsafe {
        OwnedHandle::from_raw_handle(
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                std::process::id(),
            )
            .map_err(|e| e.to_string())?
            .0,
        )
    };
    Command::new(cleanup)
        .arg("--cleanup-update-observer")
        .arg(result)
        .stdin(Stdio::from(owner))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(super) fn collect(exe: &Path, result: &Path, wait: bool) -> Result<(), String> {
    if wait {
        let process = HANDLE(io::stdin().as_raw_handle());
        // SAFETY: The installed neutral only waits on the inherited observer process handle.
        if unsafe {
            GetProcessId(process) == 0 || WaitForSingleObject(process, 30_000) != WAIT_OBJECT_0
        } {
            return Err("The observer has not exited. Retry collection.".into());
        }
    }
    let dir = result.parent().ok_or("Missing update result directory.")?;
    super::result_file::check_directory(dir)?;
    let _anchors = physical::directories(dir)?;
    if result != dir.join("result.json") {
        return Err("Unexpected release observation path.".into());
    }
    let receipt = authenticode::hold(result)?;
    physical::identity(result, &receipt, false)?;
    let receipt: serde_json::Value =
        serde_json::from_reader(receipt.take(16384)).map_err(|e| e.to_string())?;
    let version = receipt["version"]
        .as_str()
        .ok_or("Missing observed version.")?;
    super::policy::version(version)?;
    if !matches!(receipt["status"].as_str(), Some("installed" | "failed")) {
        return Err("No final installation result.".into());
    }
    let source = dir.join("atd-install-integration.exe");
    let mut file = match OpenOptions::new()
        .access_mode((FILE_GENERIC_READ | DELETE).0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .share_mode(FILE_SHARE_READ.0)
        .open(&source)
    {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    physical::identity(&source, &file, false)?;
    let mut self_image = authenticode::hold(exe)?;
    let own = authenticode::sha256(&mut self_image)?;
    if own != authenticode::sha256(&mut file)? {
        let packages = physical::expected_root()?.join("packages");
        let _held = physical::directories(&packages)?;
        let asset: Asset = serde_json::from_reader(
            authenticode::hold(&packages.join("atd-pending.json"))?.take(131072),
        )
        .map_err(|e| e.to_string())?;
        if asset.version != version || asset.kind != "Full" {
            return Err(
                "Use the signed target-version neutral to retry observer collection.".into(),
            );
        }
        let actual =
            package::verify_cached(&packages, &asset, &packages.join(&asset.file_name), true)?;
        let mut zip = zip::ZipArchive::new(&actual).map_err(|e| e.to_string())?;
        let name = zip
            .file_names()
            .find(|name| {
                name.strip_prefix("lib/")
                    .and_then(|s| s.split_once('/'))
                    .is_some_and(|(_, p)| p == "atd-install-integration.exe")
            })
            .ok_or("Missing certified observer.")?
            .to_owned();
        Member::extract(
            &mut zip.by_name(&name).map_err(|e| e.to_string())?,
            &mut io::sink(),
        )
        .and_then(|member| member.verify(&mut file))
        .map_err(|e| e.to_string())?;
    } else {
        authenticode::embedded(exe, &self_image)?.release_profile()?;
    }
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: Delete only this verified, exclusively held link. No directory sweep or path reopen.
    unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileDispositionInfo,
            (&raw const disposition).cast(),
            size_of_val(&disposition) as u32,
        )
    }
    .map_err(|e| e.to_string())
}
