#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let observer = args.first().is_some_and(|s| s == "--record-update-result");
    match atd_install::installation::launch(args) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            if !observer {
                eprintln!("Atd installer: {error}");
            }
            std::process::ExitCode::FAILURE
        }
    }
}

#[cfg(not(windows))]
fn main() -> std::process::ExitCode {
    std::process::ExitCode::FAILURE
}
