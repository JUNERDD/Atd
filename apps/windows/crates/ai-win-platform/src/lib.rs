//! Shared Windows OS identity, Authenticode verification, owner-SDDL named pipes, and
//! foreground/session target security guards.

pub mod authenticode;
pub mod identity;
pub mod pipe;
#[cfg(windows)]
pub mod target_guard;
