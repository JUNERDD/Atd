pub(crate) mod clipboard_image;
pub(crate) mod dpi_geometry;
mod guide_surface;

#[cfg(windows)]
pub(crate) mod guide;
mod system_settings;

#[cfg(windows)]
pub(crate) mod apartment;
#[cfg(windows)]
mod appearance;
#[cfg(windows)]
mod backdrop;
mod chrome_drag;
#[cfg(windows)]
mod composition;
#[cfg(windows)]
pub(crate) mod d2d_target;
#[cfg(windows)]
pub(crate) mod drop_image;
mod file_drop;
mod focus_policy;
#[cfg(windows)]
pub(crate) mod fs;
#[cfg(windows)]
pub(crate) mod native_window;
#[cfg(windows)]
mod paint;
#[cfg(windows)]
pub(crate) mod placement;
#[cfg(windows)]
pub(crate) mod system_menu;
#[cfg(windows)]
pub(crate) mod target_guard;
#[cfg(windows)]
pub(crate) mod uia;
#[cfg(windows)]
pub mod windows;
#[cfg(windows)]
pub(crate) mod winrt_async;
#[cfg(windows)]
pub(crate) mod wndproc;

#[cfg(windows)]
pub use appearance::{AppearanceWatcher, SystemAppearance};
#[cfg(windows)]
pub use file_drop::{DropContent, DropEvent, ImageFormat};
#[cfg(windows)]
pub use placement::PanelPreferences;
#[cfg(windows)]
pub use system_settings::open_system_settings;
#[cfg(windows)]
pub use windows::{Surface, Window, WindowEvent, WindowManager};

#[cfg(windows)]
pub(crate) fn random_bytes<const N: usize>() -> ::windows::core::Result<[u8; N]> {
    use ::windows::Win32::Security::Cryptography::{
        BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
    };

    let mut bytes = [0u8; N];
    // SAFETY: Uses Windows' system-preferred CSPRNG to fill the initialized fixed-size buffer.
    unsafe { BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG).ok()? };
    Ok(bytes)
}

#[cfg(windows)]
pub(crate) fn random_hex<const N: usize>() -> ::windows::core::Result<String> {
    use std::fmt::Write as _;

    let bytes = random_bytes::<N>()?;
    let mut hex = String::with_capacity(N * 2);
    for byte in bytes {
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

#[cfg(windows)]
pub(crate) fn random_hex_16() -> ::windows::core::Result<String> {
    random_hex::<16>()
}

#[cfg(all(test, not(windows)))]
#[allow(dead_code)]
#[path = "../hotkeys/gating.rs"]
mod hotkeys_gating_portable_tests;
