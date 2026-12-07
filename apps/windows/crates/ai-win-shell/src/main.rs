#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

#[cfg(windows)]
mod app;
#[cfg(windows)]
mod capabilities;
#[cfg(windows)]
mod diagnostics;
#[cfg(windows)]
mod lifecycle;
#[cfg(any(windows, test))]
mod win32;

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    match app::app_loop::run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            app::platform::report_startup_failure(&error);
            std::process::ExitCode::FAILURE
        }
    }
}

#[cfg(not(windows))]
fn main() -> std::process::ExitCode {
    eprintln!("Atd's Win32 desktop shell runs on Windows.");
    std::process::ExitCode::FAILURE
}
