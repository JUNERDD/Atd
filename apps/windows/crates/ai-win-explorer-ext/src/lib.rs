#[cfg(windows)]
mod command;
#[cfg(windows)]
mod factory;
#[cfg(windows)]
pub mod handoff;
pub mod protocol;

pub use protocol::{
    CLASS_ID, KNOWN_MENU_LABELS, is_reserved_dos_device_name, menu_label_for_chinese,
};

#[cfg(windows)]
pub const CLASS: windows::core::GUID = windows::core::GUID::from_u128(protocol::CLASS_U128);

#[cfg(windows)]
pub fn menu_label() -> &'static str {
    // SAFETY: This reads the calling user's UI language, without retaining Win32 state.
    let chinese =
        unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() } & 0x03ff == 4;
    protocol::menu_label_for_chinese(chinese)
}
