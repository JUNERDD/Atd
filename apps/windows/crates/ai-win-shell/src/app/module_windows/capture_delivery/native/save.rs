use std::{cell::Cell, ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf};
use windows::{
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree},
        UI::{
            Shell::{
                FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_OVERWRITEPROMPT, FOS_PATHMUSTEXIST,
                FileSaveDialog, IFileDialog, IFileSaveDialog, SIGDN_FILESYSPATH,
            },
            WindowsAndMessaging::{KillTimer, SetTimer},
        },
    },
    core::{HSTRING, Result},
};

pub(in super::super) fn choose(
    owner: HWND,
    filename: &str,
    extension: &str,
    expired: &dyn Fn() -> bool,
) -> Result<Option<PathBuf>> {
    if expired() {
        return Ok(None);
    }
    // SAFETY: The dialog and its closure remain on the owner STA. Timer holds the
    // context until Show's modal loop exits. CoTaskMemFree releases Shell's string.
    unsafe {
        let dialog: IFileSaveDialog =
            CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)?;
        let flags =
            dialog.GetOptions()? | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR | FOS_PATHMUSTEXIST;
        dialog.SetOptions(flags & !FOS_OVERWRITEPROMPT)?;
        dialog.SetFileName(&HSTRING::from(filename))?;
        dialog.SetDefaultExtension(&HSTRING::from(extension))?;
        show(&dialog, owner, expired)
    }
}

pub(super) fn show(
    dialog: &IFileDialog,
    owner: HWND,
    expired: &dyn Fn() -> bool,
) -> Result<Option<PathBuf>> {
    if expired() {
        return Ok(None);
    }
    let context = Picker { dialog, expired };
    let guard = Timer::start(&context)?;
    // SAFETY: The dialog and callback remain on their own STA until Show returns.
    let result = unsafe { dialog.Show(Some(owner)) };
    drop(guard);
    if expired() {
        return Ok(None);
    }
    match result {
        Err(error) if error.code() == ERROR_CANCELLED.to_hresult() => Ok(None),
        Ok(()) => {
            // SAFETY: Selection belongs to the completed dialog on this STA. Shell allocates
            // the filesystem path string, which we copy and free here.
            unsafe {
                let item = dialog.GetResult()?;
                let value = item.GetDisplayName(SIGDN_FILESYSPATH)?;
                let path = OsString::from_wide(value.as_wide()).into();
                CoTaskMemFree(Some(value.as_ptr().cast()));
                Ok(Some(path))
            }
        }
        Err(error) => Err(error),
    }
}

struct Picker<'a> {
    dialog: &'a IFileDialog,
    expired: &'a dyn Fn() -> bool,
}

thread_local! {
    static OPEN: Cell<(usize, *const ())> = const { Cell::new((0, std::ptr::null())) };
}

struct Timer<'a>(usize, &'a Picker<'a>);

impl<'a> Timer<'a> {
    fn start(picker: &'a Picker<'a>) -> Result<Self> {
        if OPEN.get().0 != 0 {
            return Err(windows::Win32::Foundation::E_ABORT.into());
        }
        // SAFETY: The current STA dispatches this timer callback during the modal loop.
        let timer = unsafe { SetTimer(None, 0, 100, Some(tick)) };
        if timer == 0 {
            return Err(windows::core::Error::from_thread());
        }
        OPEN.set((timer, (picker as *const Picker<'_>).cast()));
        Ok(Self(timer, picker))
    }
}

impl Drop for Timer<'_> {
    fn drop(&mut self) {
        debug_assert_eq!(OPEN.get().1, (self.1 as *const Picker<'_>).cast());
        OPEN.set((0, std::ptr::null()));
        // SAFETY: This is the timer installed by start on the current STA.
        let _ = unsafe { KillTimer(None, self.0) };
    }
}

unsafe extern "system" fn tick(_: HWND, _: u32, timer: usize, _: u32) {
    let (active, context) = OPEN.get();
    if active == timer && !context.is_null() {
        // SAFETY: The active timer's guard keeps the Picker on this STA alive.
        let picker = unsafe { &*context.cast::<Picker<'_>>() };
        if (picker.expired)() {
            // SAFETY: Close only the live, already authorized picker on its owner STA.
            let _ = unsafe { picker.dialog.Close(ERROR_CANCELLED.to_hresult()) };
        }
    }
}
