use super::shell_modules::Register;

/// Startup registration for hotkeys, captures, selection and recording. An empty table declares
/// no capabilities. Each installed provider probes availability before returning its handler.
pub(super) const REGISTRATIONS: &[Register] = &[];
