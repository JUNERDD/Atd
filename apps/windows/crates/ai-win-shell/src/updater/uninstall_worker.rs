use super::{
    authenticode, install_owner,
    installation::integrate,
    physical, transition, uninstall, uninstall_job,
    uninstall_retry::{Retry, present},
};
use std::{
    os::windows::fs::MetadataExt,
    os::windows::io::{FromRawHandle, OwnedHandle},
    path::Path,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError, HLOCAL, LocalFree},
        Security::{
            Authorization::{
                ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
            },
            PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
        },
        Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
        System::Threading::CreateMutexW,
    },
    core::HSTRING,
};

pub(super) fn run(root: &Path, silent: bool) -> Result<(), String> {
    let _transition = transition::begin()?;
    let canonical = physical::expected_root()?;
    if !root.is_absolute() || root.canonicalize().ok() != Some(canonical.clone()) {
        return Err("Unexpected Atd uninstall target.".into());
    }
    preflight(&canonical)?;
    let current = canonical.join("current");
    let anchored = physical::directories(&current)?;
    let exe = std::env::current_exe()
        .and_then(|e| e.canonicalize())
        .map_err(|e| e.to_string())?;
    if exe.starts_with(&canonical) {
        return Err("The uninstall worker must run outside the installation.".into());
    }
    let pin = option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or("Missing Atd uninstall signer.")?;
    let neutral = current.join("atd-install-integration.exe");
    let mut installed = authenticode::hold(&neutral)?;
    let mut worker = authenticode::hold(&exe)?;
    physical::identity(&neutral, &installed, false)?;
    physical::identity(&exe, &worker, false)?;
    authenticode::product(&neutral, &installed, pin)?;
    authenticode::product(&exe, &worker, pin)?;
    if authenticode::sha256(&mut installed)? != authenticode::sha256(&mut worker)? {
        return Err("The installed uninstall worker changed.".into());
    }
    let _shell = wait_for_shell()?;
    uninstall::owner(&current)?;
    install_owner::check(true)?;
    let update = canonical.join("Update.exe");
    let tool = authenticode::hold(&update)?;
    physical::identity(&update, &tool, false)?;
    authenticode::product(&update, &tool, pin)?;
    let retry = Retry::new(
        &canonical,
        anchored
            .get(anchored.len() - 2)
            .ok_or("Missing Atd install anchor.")?,
        pin,
    )?;
    integrate(&current, &current.join("Atd.exe"), true)?;
    // CreateProcessW opens only the already checked image. Release the shared read handles
    // before resuming it so the SDK can then unlink the old installation.
    let child =
        uninstall_job::Uninstaller::suspended(&update, &canonical, retry.scratch(), silent)?;
    drop(anchored);
    drop(installed);
    drop(tool);
    let result = child.finish().and_then(|()| {
        retry.remove_empty(&canonical)?;
        confirmed_removed(&canonical)
    });
    if let Err(error) = result {
        return match retry.restore(&canonical) {
            Ok(()) => Err(error),
            Err(recovery) => Err(format!(
                "{error} The uninstall entry could not be restored: {recovery}"
            )),
        };
    }
    Ok(())
}

fn confirmed_removed(root: &Path) -> Result<(), String> {
    if present(root)? || install_owner::has_arp()? {
        return Err("Velopack did not remove the confirmed installation and its entry.".into());
    }
    Ok(())
}

fn preflight(root: &Path) -> Result<(), String> {
    // Velopack 1.2.161 quotes the root in a delayed cmd.exe command. Refuse substitutions and
    // redirected child directories rather than letting the SDK act on a different location.
    if root
        .as_os_str()
        .to_string_lossy()
        .contains(['%', '!', '"', '\r', '\n'])
    {
        return Err(
            "The Atd installation path cannot be passed safely to Velopack uninstall.".into(),
        );
    }
    let parent = root.parent().ok_or("Missing Atd installation parent.")?;
    if std::env::var_os("LOCALAPPDATA")
        .and_then(|path| Path::new(&path).canonicalize().ok())
        .as_deref()
        != Some(parent)
    {
        return Err(
            "The Windows application data folder does not match the install location.".into(),
        );
    }
    for location in [root, parent] {
        for name in ["cmd.exe", "choice.exe"] {
            if present(&location.join(name))? {
                return Err("An executable would shadow the Windows uninstall command.".into());
            }
        }
    }
    for variable in ["AI_AGENT_DATA_DIR", "AI_ATD_HOME"] {
        if std::env::var_os(variable)
            .and_then(|data| Path::new(&data).canonicalize().ok())
            .is_some_and(|data| data.starts_with(root))
        {
            return Err(
                "Atd user data is inside this installation. Move it before uninstalling.".into(),
            );
        }
    }
    inspect_tree(root)
}

fn inspect_tree(path: &Path) -> Result<(), String> {
    for entry in std::fs::read_dir(path).map_err(|error| error.to_string())? {
        let child = entry.map_err(|error| error.to_string())?.path();
        let info = std::fs::symlink_metadata(&child).map_err(|error| error.to_string())?;
        if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(format!(
                "Unexpected redirected file in the Atd installation: {child:?}."
            ));
        }
        if info.is_dir() {
            inspect_tree(&child)?;
        }
    }
    Ok(())
}

fn wait_for_shell() -> Result<OwnedHandle, String> {
    let identity = atd_explorer_ext::handoff::Identity::current()?;
    let name = HSTRING::from(identity.mutex);
    let sddl = HSTRING::from(format!("D:P(A;;GA;;;{})", identity.sid));
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Err(error) = transition::require_shell_exit() {
            if Instant::now() >= deadline {
                return Err(error);
            }
            std::thread::sleep(Duration::from_millis(200));
            continue;
        }
        // SAFETY: The descriptor is locally allocated for this CreateMutex call; the mutex
        // handle is transferred to OwnedHandle and held until uninstall completes.
        let (handle, exists) = unsafe {
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                &sddl,
                SDDL_REVISION_1,
                &mut descriptor,
                None,
            )
            .map_err(|e| e.to_string())?;
            let attrs = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor.0,
                bInheritHandle: false.into(),
            };
            let result = CreateMutexW(Some(&attrs), false, &name);
            let exists = GetLastError() == ERROR_ALREADY_EXISTS;
            LocalFree(Some(HLOCAL(descriptor.0)));
            let owned = OwnedHandle::from_raw_handle(result.map_err(|e| e.to_string())?.0);
            (owned, exists)
        };
        if !exists {
            return Ok(handle);
        }
        drop(handle);
        if Instant::now() >= deadline {
            return Err("Quit Atd before uninstalling, then retry.".into());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}
