mod controller;
mod desktop_pins;
mod pin_input;
mod pin_menu;
mod pins_model;
mod presentation;
mod preview_capture;
mod report_retry;
mod sync_controller;
mod webview;
mod widget_files;
mod windows;
mod z_order;

pub use controller::register;
pub use pin_input::record_press;
pub use presentation::route as valid_route;

#[cfg(feature = "win11-widgets-board")]
pub(crate) mod board_provider;
