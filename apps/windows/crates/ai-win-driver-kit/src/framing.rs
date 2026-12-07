//! Re-exports `ai_win_core::framing::Framing` alongside the big-endian V2 driver frame helpers.

pub use crate::transport::{DRIVER_FRAMING, read_frame, write_frame};
pub use ai_win_core::framing::Framing;
