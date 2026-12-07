mod broker;
mod listener;
mod process;
mod service_link;
mod service_log;
mod service_supervisor;

pub use service_supervisor::{ServiceHealth, ServiceSupervisor, Snapshot};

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

pub(crate) mod system_proxy;
