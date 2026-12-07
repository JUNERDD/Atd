#[cfg(windows)]
mod broker;
#[cfg(windows)]
mod listener;
#[cfg(windows)]
pub(crate) mod process;
#[cfg(windows)]
mod service_link;
#[cfg(windows)]
mod service_log;
#[cfg(windows)]
mod service_supervisor;

#[cfg(windows)]
pub use service_supervisor::{ServiceHealth, ServiceSupervisor, Snapshot};

#[cfg(windows)]
pub fn data_dir() -> Result<std::path::PathBuf, String> {
    let override_dir = match std::env::var("AI_AGENT_DATA_DIR") {
        Ok(value) => Some(value),
        Err(std::env::VarError::NotPresent) => None,
        Err(_) => return Err("Invalid AI_AGENT_DATA_DIR".into()),
    };
    ai_win_core::supervisor::endpoint::data_directory(
        override_dir.as_deref(),
        std::env::var_os("LOCALAPPDATA").map(Into::into),
        cfg!(debug_assertions),
    )
    .map_err(str::to_owned)
}

#[cfg(windows)]
pub(crate) mod system_proxy;

#[cfg(windows)]
pub(crate) mod add_files_handoff;

#[cfg(windows)]
pub(crate) use atd_install::{explorer_sparse, startup};
#[cfg(all(test, not(windows)))]
#[allow(dead_code)]
mod explorer_policy;
#[cfg(windows)]
pub(crate) mod idle;
#[cfg_attr(not(windows), allow(dead_code))]
mod idle_policy;
#[cfg(windows)]
pub(crate) mod power;
#[cfg(windows)]
pub(crate) mod readiness;
#[cfg(windows)]
pub(crate) mod sleep_guard;
#[cfg(all(test, not(windows)))]
#[allow(dead_code)]
mod startup_policy;
#[cfg(windows)]
pub(crate) mod system_activity;
