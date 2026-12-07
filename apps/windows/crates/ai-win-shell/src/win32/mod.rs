mod clipboard_image;
pub(crate) mod dpi_geometry;
mod guide_surface;

#[cfg(windows)]
pub(crate) mod guide;
mod system_settings;

#[cfg(windows)]
mod appearance;
#[cfg(windows)]
mod backdrop;
mod chrome_drag;
#[cfg(windows)]
mod composition;
#[cfg(windows)]
pub(crate) mod drop_image;
#[cfg(windows)]
mod file_drop;
#[cfg(windows)]
mod focus_policy;
#[cfg(windows)]
mod paint;
#[cfg(windows)]
mod placement;
#[cfg(windows)]
pub(crate) mod system_menu;
#[cfg(windows)]
pub mod windows;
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
