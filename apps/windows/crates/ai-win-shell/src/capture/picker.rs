#[cfg_attr(not(windows), allow(dead_code))]
mod area;
pub(super) mod elements;
#[cfg(windows)]
mod region;
#[cfg(windows)]
pub(super) mod start;
#[cfg(windows)]
pub(super) use area::Area;
#[cfg(windows)]
pub(super) use region::RegionPick;
#[cfg(windows)]
use {
    windows::{
        Graphics::Capture::{GraphicsCaptureItem, GraphicsCapturePicker},
        Win32::{Foundation::HWND, UI::Shell::IInitializeWithWindow},
        core::{Interface, Result},
    },
    windows_future::IAsyncOperation,
};

#[cfg(windows)]
pub(super) fn choose(owner: HWND) -> Result<IAsyncOperation<GraphicsCaptureItem>> {
    let picker = GraphicsCapturePicker::new()?;
    let init: IInitializeWithWindow = picker.cast()?;
    // SAFETY: The trusted panel document owns this live top-level HWND on the current STA.
    unsafe { init.Initialize(owner)? };
    picker.PickSingleItemAsync()
}
