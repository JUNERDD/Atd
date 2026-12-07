use std::{ffi::OsString, io, os::windows::ffi::OsStringExt, path::PathBuf, ptr::null_mut};

use windows_sys::Win32::{
    Foundation::MAX_PATH,
    UI::Shell::{CSIDL_LOCAL_APPDATA, SHGFP_TYPE_CURRENT, SHGetFolderPathW},
};

use super::{reply, storage_authority::prepare_directory};

pub(super) fn prepare() -> io::Result<()> {
    let mut path = [0u16; MAX_PATH as usize];
    // SAFETY: A null token requests the current user's shell folder. Path receives MAX_PATH units.
    let result = unsafe {
        SHGetFolderPathW(
            null_mut(),
            CSIDL_LOCAL_APPDATA as i32,
            null_mut(),
            SHGFP_TYPE_CURRENT as u32,
            path.as_mut_ptr(),
        )
    };
    if result < 0 {
        return Err(io::Error::other(format!(
            "could not resolve LocalAppData (HRESULT {result:#x})"
        )));
    }
    let end = path
        .iter()
        .position(|&unit| unit == 0)
        .ok_or_else(|| io::Error::other("Windows returned an unterminated LocalAppData path"))?;
    let dir = PathBuf::from(OsString::from_wide(&path[..end])).join("Atd Windows Keyring");
    prepare_directory(&dir)?;
    let value = dir
        .to_str()
        .ok_or_else(|| io::Error::other("LocalAppData path is not valid Unicode"))?;
    reply(value)
}
