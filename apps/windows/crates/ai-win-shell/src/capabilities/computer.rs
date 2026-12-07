#[path = "../computer/mod.rs"]
mod provider;
pub(crate) use provider::browser::verify_browser_command;

use super::shell_modules::Register;

pub(super) const REGISTRATIONS: &[Register] = &[
    // Restore an interrupted browser capture's device lease before starting the coordinator.
    provider::chrome::register,
    provider::register,
    provider::apps::register,
    provider::browser::register,
];
