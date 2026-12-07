#[cfg(windows)]
pub mod browser_stdio;
#[cfg(windows)]
pub mod dev_receipt;
#[cfg(any(windows, test))]
mod frame_progress;
pub mod framing;
pub mod hello;
#[cfg(windows)]
pub mod identity;
#[cfg(any(windows, test))]
mod image_resources;
pub mod k2;
#[cfg(windows)]
pub mod pipe;
#[cfg(windows)]
pub mod pipe_connect;
#[cfg(any(windows, test))]
pub mod product;
#[cfg(windows)]
pub mod relay;
#[cfg(windows)]
pub mod signer;
#[cfg(any(windows, test))]
mod stdio_pair;
#[cfg(any(windows, test))]
mod version_info;

#[cfg(test)]
mod product_tests;
