//! Contracts shared by the Windows host and its helper processes.

pub use win_path;

pub mod bridge;
pub mod capabilities;
pub mod diagnostics;
pub mod explorer_protocol;
pub mod framing;
pub mod hotkeys;
pub mod localization;
pub mod relay;
pub mod supervisor;
