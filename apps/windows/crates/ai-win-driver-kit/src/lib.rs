//! Windows computer driver wire models shared with the shell. Swift's AIComputerDriverKit owns
//! the version 2 JSON shape. The protocol describes effects, and grants stay outside the wire.

mod capabilities;
mod failure;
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
