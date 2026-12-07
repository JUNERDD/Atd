#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

#[cfg(windows)]
mod app;
#[cfg(windows)]
mod capabilities;
#[cfg(windows)]
mod diagnostics;
#[cfg(windows)]
mod lifecycle;
#[cfg(windows)]
mod updater;
#[cfg(windows)]
mod widgets;
#[cfg(any(windows, test))]
mod win32;

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if let Some(result) = lifecycle::explorer_sparse::command_line(&args) {
        return match result {
            Ok(()) => std::process::ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("{error}");
                std::process::ExitCode::FAILURE
            }
        };
    }
    if let Some(code) = updater::verify_command(&args) {
        return code;
    }
    if let Some(code) = updater::maintenance_cli::command(&args) {
        return code;
    }
    if let Some(result) = capabilities::verify_browser_command(&args) {
        return result;
    }
    match app::app_loop::run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            if args
                .first()
                .is_some_and(|arg| arg == "--pending-update-session")
            {
                updater::maintenance_cli::report(Err(error), None, None);
            } else {
                app::platform::report_startup_failure(&error);
            }
            std::process::ExitCode::FAILURE
        }
    }
}

#[cfg(not(windows))]
fn main() -> std::process::ExitCode {
    eprintln!("Atd's Win32 desktop shell runs on Windows.");
    std::process::ExitCode::FAILURE
}

#[cfg(all(test, not(windows)))]
#[path = "lifecycle/explorer_policy.rs"]
mod explorer_policy;
#[cfg(all(test, not(windows)))]
#[path = "lifecycle/idle_policy.rs"]
mod idle_policy;
#[cfg(all(test, not(windows)))]
#[path = "lifecycle/startup_policy.rs"]
mod startup_policy;

#[cfg(all(test, not(windows)))]
#[path = "widgets/portable_tests.rs"]
mod widget_portable_tests;

#[cfg(all(test, not(windows)))]
#[path = "app/activation_inbox.rs"]
mod activation_inbox;

#[cfg(all(test, not(windows)))]
#[path = "updater/portable_tests.rs"]
mod updater;
