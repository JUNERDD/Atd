mod area;
pub(super) mod elements;
mod region;
pub(super) mod start;
pub(super) use area::Area;
pub(super) use region::RegionPick;
use windows::{
    Graphics::Capture::{GraphicsCaptureItem, GraphicsCapturePicker},
    Win32::{Foundation::HWND, UI::Shell::IInitializeWithWindow},
    core::{Interface, Result},
};
use windows_future::IAsyncOperation;

pub(super) fn choose(owner: HWND) -> Result<IAsyncOperation<GraphicsCaptureItem>> {
    let picker = GraphicsCapturePicker::new()?;
    let init: IInitializeWithWindow = picker.cast()?;
    // SAFETY: The trusted panel document owns this live top-level HWND on the current STA.
    unsafe { init.Initialize(owner)? };
    picker.PickSingleItemAsync()
}
