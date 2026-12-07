use super::{startup_policy::approved, user_registry};
use ai_win_core::diagnostics::startup::Startup;
use windows::{Win32::System::Registry::RRF_RT_REG_BINARY, core::w};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

fn command() -> Result<String, String> {
    let path = std::env::current_exe().map_err(|e| e.to_string())?;
    command_for(&path)
}

fn command_for(path: &std::path::Path) -> Result<String, String> {
    let path = path
        .to_str()
        .ok_or("Atd has an invalid installation path.")?;
    Ok(format!("\"{path}\" --launched-at-login"))
}

pub fn status() -> Startup {
    observed().map_or(Startup::Unknown("probe_unavailable"), Startup::Enabled)
}

fn observed() -> Result<bool, String> {
    if cfg!(debug_assertions) {
        return Ok(false);
    }
    let Some(run) = user_registry::text(RUN, w!("Atd"))? else {
        return Ok(false);
    };
    if !run.eq_ignore_ascii_case(&command()?) {
        return Ok(false);
    }
    let approval = user_registry::read(APPROVED, w!("Atd"), RRF_RT_REG_BINARY, 12)?;
    approved(approval.as_deref()).ok_or_else(|| "Windows startup approval is unrecognized.".into())
}

pub fn set(enabled: bool) -> Result<bool, String> {
    if cfg!(debug_assertions) {
        return Ok(false);
    }
    if enabled {
        user_registry::set_text(RUN, w!("Atd"), &command()?)?;
    } else {
        remove_owned(&std::env::current_exe().map_err(|e| e.to_string())?)?;
    }
    // StartupApproved is Windows' decision and is intentionally never mutated.
    observed()
}

pub(super) fn remove_owned(image: &std::path::Path) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        let command = command_for(image)?;
        if user_registry::text(RUN, w!("Atd"))?.is_some_and(|s| s.eq_ignore_ascii_case(&command)) {
            user_registry::delete_value(RUN, w!("Atd"))?;
        }
    }
    Ok(())
}
