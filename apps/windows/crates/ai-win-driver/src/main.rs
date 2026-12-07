#[cfg(windows)]
mod capture;
#[cfg(windows)]
mod guard;
#[cfg(windows)]
mod input;
#[cfg(windows)]
mod screen_state;
#[cfg(windows)]
mod server;
#[cfg(windows)]
mod uia;

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    match server::run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("atd-computer-driver: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("atd-computer-driver requires Windows");
    std::process::exit(69);
}
