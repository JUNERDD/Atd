use super::texture::Pixels;
use windows::Win32::{
    Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND},
    Graphics::Gdi::{BI_RGB, BITMAPINFOHEADER},
    System::{DataExchange::*, Memory::*},
};

struct Memory(HGLOBAL);
impl Drop for Memory {
    fn drop(&mut self) {
        // SAFETY: Windows owns the buffer only after a successful SetClipboardData.
        let _ = unsafe { GlobalFree(Some(self.0)) };
    }
}
struct Open;
impl Drop for Open {
    fn drop(&mut self) {
        // SAFETY: Paired with this invocation's OpenClipboard.
        let _ = unsafe { CloseClipboard() };
    }
}

pub(super) fn copy(owner: HWND, pixels: &Pixels, active: impl Fn() -> bool) -> Result<(), String> {
    let n = pixels.bgra.len();
    if n == 0
        || n > 128_000_000
        || (u64::from(pixels.width) * u64::from(pixels.height)).checked_mul(4) != Some(n as u64)
    {
        return Err("Invalid screenshot dimensions.".into());
    }
    let header = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: pixels.width as i32,
        biHeight: -(pixels.height as i32),
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        biSizeImage: n as u32,
        ..Default::default()
    };
    // SAFETY: Allocate the complete top-down DIB first. Ownership is transferred under the
    // clipboard lock only if the observed sequence and the original document are still active.
    unsafe {
        let generation = GetClipboardSequenceNumber();
        if generation == 0 || !active() {
            return Err("The clipboard is unavailable.".into());
        }
        let handle = Memory(
            GlobalAlloc(GMEM_MOVEABLE, n + header.biSize as usize).map_err(|e| e.to_string())?,
        );
        let address = GlobalLock(handle.0).cast::<u8>();
        if address.is_null() {
            return Err("Windows could not allocate clipboard pixels.".into());
        }
        address.cast::<BITMAPINFOHEADER>().write(header);
        address
            .add(header.biSize as usize)
            .copy_from_nonoverlapping(pixels.bgra.as_ptr(), n);
        let _ = GlobalUnlock(handle.0);
        OpenClipboard(Some(owner)).map_err(|_| "Clipboard is busy.")?;
        let _open = Open;
        if GetClipboardSequenceNumber() != generation || !active() {
            return Err("Clipboard or capture changed.".into());
        }
        EmptyClipboard()
            .and_then(|_| SetClipboardData(8, Some(HANDLE(handle.0.0))))
            .map_err(|e| e.to_string())?;
        std::mem::forget(handle);
    }
    Ok(())
}
