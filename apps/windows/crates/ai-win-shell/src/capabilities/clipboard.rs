use windows::Win32::{
    Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND},
    System::{DataExchange::*, Memory::*},
};
const UNICODE: u32 = 13;
struct Open;
impl Drop for Open {
    fn drop(&mut self) {
        // SAFETY: Paired with the successful OpenClipboard on this thread.
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

pub fn write(owner: HWND, text: &str) -> Result<(), String> {
    if text.contains('\0') {
        return Err("Clipboard text contains NUL".into());
    }
    let data: Vec<_> = text.encode_utf16().chain(Some(0)).collect();
    // SAFETY: Allocate and fill a movable buffer before emptying the clipboard. Windows takes
    // ownership only on successful SetClipboardData; all failure paths free the allocation.
    unsafe {
        OpenClipboard(Some(owner)).map_err(|_| "Clipboard is busy")?;
        let _close = Open;
        let mem = GlobalAlloc(GMEM_MOVEABLE, data.len() * 2).map_err(|e| e.to_string())?;
        let ptr = GlobalLock(mem).cast::<u16>();
        if ptr.is_null() {
            let _ = GlobalFree(Some(mem));
            return Err("Cannot lock clipboard memory".into());
        }
        ptr.copy_from_nonoverlapping(data.as_ptr(), data.len());
        let _ = GlobalUnlock(mem);
        if let Err(e) =
            EmptyClipboard().and_then(|_| SetClipboardData(UNICODE, Some(HANDLE(mem.0))))
        {
            let _ = GlobalFree(Some(mem));
            return Err(e.to_string());
        }
        Ok(())
    }
}

pub fn read(owner: HWND) -> Result<String, String> {
    // SAFETY: The clipboard stays open while the HGLOBAL is locked; bounded read through first NUL.
    unsafe {
        OpenClipboard(Some(owner)).map_err(|_| "Clipboard is busy")?;
        let _close = Open;
        if IsClipboardFormatAvailable(UNICODE).is_err() {
            return Ok(String::new());
        }
        let mem = HGLOBAL(GetClipboardData(UNICODE).map_err(|e| e.to_string())?.0);
        let n = (GlobalSize(mem) / 2).min(2_000_001);
        let ptr = GlobalLock(mem).cast::<u16>();
        if ptr.is_null() {
            return Err("Cannot lock clipboard memory".into());
        }
        let raw = std::slice::from_raw_parts(ptr, n);
        let value = raw
            .iter()
            .position(|c| *c == 0)
            .and_then(|end| String::from_utf16(&raw[..end]).ok());
        let _ = GlobalUnlock(mem);
        value
            .filter(|s| s.chars().count() <= 1_000_000)
            .ok_or_else(|| "Clipboard text exceeds the limit or is invalid".to_string())
    }
}
