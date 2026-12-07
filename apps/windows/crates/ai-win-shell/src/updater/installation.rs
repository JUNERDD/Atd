use crate::{authenticode, explorer_sparse, registrations, uninstall};
use std::{ffi::OsString, path::Path, process::Command};
use velopack::VelopackApp;
use windows::Win32::{
    Foundation::APPMODEL_ERROR_NO_PACKAGE, Storage::Packaging::Appx::GetCurrentPackageFullName,
};

pub fn launch(args: Vec<OsString>) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let root = exe.parent().ok_or("Missing installation directory.")?;

    let mut size = 0;
    // SAFETY: The NULL-buffer query discriminates a truly unpackaged installer caller.
    if unsafe { GetCurrentPackageFullName(&mut size, None) } != APPMODEL_ERROR_NO_PACKAGE {
        return Err("Installation must run outside the Atd package.".into());
    }
    if let [flag, result] = args.as_slice()
        && (flag == "--collect-update-result" || flag == "--cleanup-update-observer")
    {
        return super::observer_cleanup::collect(
            &exe,
            Path::new(result),
            flag == "--cleanup-update-observer",
        );
    }
    if let [flag, version, ready] = args.as_slice()
        && flag == "--record-update-result"
    {
        return super::observer_result::record(
            &exe,
            version.to_str().ok_or("Invalid target version.")?,
            ready
                .to_str()
                .and_then(|s| s.parse().ok())
                .ok_or("Invalid observer startup handle.")?,
        );
    }
    if args.first().is_some_and(|s| s == "--await-update-result") {
        let [_, version] = args.as_slice() else {
            return Err("Expected --await-update-result <target-version>.".into());
        };
        return crate::updated::wait(&exe, version.to_str().ok_or("Invalid target version.")?);
    }
    if args.first().is_some_and(|s| s == "--check-install-owner") {
        crate::transition::require_shell_exit()?;
        let evidence = match &args[1..] {
            [] => None,
            [inner, hash] => Some((
                Path::new(inner),
                hash.to_str().ok_or("Invalid inner Setup hash.")?,
            )),
            _ => return Err("Expected --check-install-owner [<inner-setup.exe> <sha256>].".into()),
        };
        return crate::install_owner::check_with_setup(false, evidence);
    }
    match args.as_slice() {
        [cmd, path] if cmd == "--uninstall-target" => {
            return super::uninstall_worker::run(Path::new(path), false);
        }
        [cmd, path, silent] if cmd == "--uninstall-target" && silent == "--silent" => {
            return super::uninstall_worker::run(Path::new(path), true);
        }
        _ => (),
    }
    let maintenance = args.first().and_then(|s| s.to_str()).is_some_and(|s| {
        s.starts_with("--veloapp-")
            || s == "--confirm-installed"
            || s == "--probe-system-integration"
    });
    if !maintenance {
        let installer_activation = std::env::var_os("VELOPACK_RESTART").is_some()
            || std::env::var_os("VELOPACK_FIRSTRUN").is_some();
        crate::transition::admit(installer_activation)?;
    }
    let shell = root.join("Atd.exe");
    let held = authenticode::hold(&shell)?;
    let expected =
        option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or("Missing installer signer pin.")?;
    authenticode::product(&shell, &held, expected)?;

    if args.first().is_some_and(|s| s == "--confirm-installed") {
        let [_, requested] = args.as_slice() else {
            return Err("A requested install version is required.".into());
        };
        let expected = env!("ATD_APP_VERSION");
        let locator = velopack::locator::auto_locate_app_manifest(
            velopack::locator::LocationContext::FromCurrentExe,
        )
        .map_err(|e| e.to_string())?;
        let expected_root = super::physical::expected_root()?;
        let _anchor = super::physical::directories(&expected_root.join("current"))?;
        if root.canonicalize().ok() != Some(expected_root.join("current"))
            || requested != expected
            || locator.get_manifest_id() != "Atd"
            || locator.get_manifest_version_full_string() != expected
            || locator.get_current_bin_dir().canonicalize().ok()
                != Some(root.canonicalize().map_err(|e| e.to_string())?)
        {
            return Err("The requested Atd version was not installed.".into());
        }
        integrate(root, &shell, false)?;
        return uninstall::configure(root);
    }
    let checked_hook = |remove| {
        if let Err(error) = integrate(root, &shell, remove) {
            eprintln!("Atd integration: {error}");
            std::process::exit(1);
        }
    };
    let hook = args
        .first()
        .and_then(|a| a.to_str())
        .filter(|s| s.starts_with("--veloapp-"));
    if let Some(hook) = hook {
        if args.len() != 2
            || args[1] != env!("ATD_APP_VERSION")
            || !matches!(
                hook,
                "--veloapp-install"
                    | "--veloapp-obsolete"
                    | "--veloapp-updated"
                    | "--veloapp-uninstall"
            )
        {
            return Err("Unexpected Velopack activation or version.".into());
        }
        VelopackApp::build()
            .set_auto_apply_on_startup(false)
            .on_after_install_fast_callback(|_| checked_hook(false))
            .on_after_update_fast_callback(|_| {
                checked_hook(false);
                if let Err(e) = uninstall::configure(root) {
                    eprintln!("Atd uninstall registration: {e}");
                    std::process::exit(1);
                }
            })
            .on_before_uninstall_fast_callback(|_| checked_hook(true))
            .run();
        return Ok(());
    }
    if let Some(result) = explorer_sparse::command_line_for(&args, Ok(shell.clone())) {
        return result;
    }
    // Velopack cleans obsolete packages here. Automatic cold-start installation is
    // disabled, so every pending package must pass the shell's normal trust and quit gates.
    VelopackApp::build()
        .set_args(Vec::new())
        .set_auto_apply_on_startup(false)
        .run();
    // Some updater versions log failed fast callbacks. Independently repeat and confirm the
    // requested identity before allowing activation, including after interruption or rollback.
    integrate(root, &shell, false)?;
    uninstall::configure(root)?;
    Command::new(&shell)
        .args(args)
        .spawn()
        .map_err(|e| format!("Cannot activate Atd: {e}"))?;
    Ok(())
}

pub(super) fn integrate(root: &Path, shell: &Path, remove: bool) -> Result<(), String> {
    let args = if remove {
        vec!["--unregister-system-integration".into()]
    } else {
        let modern = root.join("Atd.Explorer.msix");
        let mut args = vec![
            "--register-system-integration".into(),
            root.join("Atd.Base.msix").into_os_string(),
        ];
        if modern.try_exists().map_err(|e| e.to_string())? {
            args.push(modern.into_os_string());
        }
        args
    };
    explorer_sparse::command_line_for(&args, Ok(shell.to_owned()))
        .ok_or("Unknown integration command.")??;
    if remove {
        registrations::remove_owned(root)?;
    }
    Ok(())
}
