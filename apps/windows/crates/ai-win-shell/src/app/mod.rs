#[cfg_attr(not(windows), allow(dead_code))]
mod activation_inbox;
#[cfg(windows)]
pub mod app_loop;
#[cfg(windows)]
pub mod single_instance;

#[cfg(windows)]
mod app_runtime;
#[cfg(windows)]
mod deferred;
#[cfg(windows)]
mod file_imports;
#[cfg(windows)]
mod message_loop;
pub(crate) mod module_windows;
#[cfg(windows)]
pub mod platform;
#[cfg(windows)]
mod renderer;
#[cfg(windows)]
mod surface_calls;
#[cfg(windows)]
mod user_apps;
#[cfg(windows)]
mod user_bridge;
#[cfg(windows)]
mod user_profile;
#[cfg(windows)]
mod window_calls;
#[cfg(windows)]
mod window_events;
