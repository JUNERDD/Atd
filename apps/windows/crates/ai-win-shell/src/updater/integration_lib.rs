#![cfg(windows)]
// Both executables use the same ownership and deployment checks. The installer entry is
// deliberately un-packaged so Windows need not stop its caller to change the sparse package.
pub mod authenticode;
mod bundle_view;
pub mod canonical;
#[path = "../lifecycle/explorer_classic.rs"]
mod explorer_classic;
#[path = "../lifecycle/explorer_policy.rs"]
mod explorer_policy;
#[path = "../lifecycle/explorer_sparse.rs"]
pub mod explorer_sparse;
pub mod install_owner;
pub mod installation;
mod interrupted;
pub mod member;
mod observer_cleanup;
mod observer_result;
pub mod package;
mod partial_arp;
pub mod physical;
pub mod policy;
mod registrations;
pub mod result_file;
#[path = "../lifecycle/startup.rs"]
pub mod startup;
#[path = "../lifecycle/startup_policy.rs"]
mod startup_policy;
pub mod transition;
mod uninstall;
mod uninstall_arp;
mod uninstall_bootstrap;
mod uninstall_job;
mod uninstall_retry;
mod uninstall_worker;
mod updated;
#[path = "../lifecycle/user_registry.rs"]
mod user_registry;
pub mod webview;
