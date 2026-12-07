use super::shell_modules::Register;

/// Computer-use and Chrome host registrations share the host's device leases and their control
/// connection. This installation has no computer worker until its provider registers here.
pub(super) const REGISTRATIONS: &[Register] = &[];
