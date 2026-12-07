//! Windows computer driver wire models and portable Computer Use admission, planning,
//! postcondition, delivery, and screen-context rules shared with `ai-win-shell`.

mod capabilities;
pub mod computer;
mod failure;
pub mod framing;
mod primitives;
mod protocol;
mod receipt;
mod requests;
mod results;
mod transport;

pub use capabilities::*;
pub use failure::*;
pub use primitives::*;
pub use protocol::*;
pub use receipt::*;
pub use requests::*;
pub use results::*;
pub use transport::*;

pub const PROTOCOL_VERSION: u32 = 2;
