use ai_win_platform::identity::{known_folder_nt_name, same_name};
use std::ffi::OsStr;
use windows::Win32::UI::Shell::{
    FOLDERID_LocalAppData, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX64,
    FOLDERID_ProgramFilesX86,
};

pub(super) fn standard_install(image_native: &OsStr, relative: &str) -> bool {
    [
        FOLDERID_ProgramFiles,
        FOLDERID_ProgramFilesX86,
        FOLDERID_ProgramFilesX64,
        FOLDERID_LocalAppData,
    ]
    .iter()
    .filter_map(|id| known_folder_nt_name(id).ok())
    .any(|root| same_name(image_native, root.join(relative).as_os_str()))
}
