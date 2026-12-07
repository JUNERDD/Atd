use crate::computer as provider;
pub(crate) use provider::browser::verify_browser_command;

use super::shell_modules::Register;

pub(super) const REGISTRATIONS: &[Register] = &[provider::register, provider::apps::register];
