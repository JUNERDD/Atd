use windows::{
    Win32::{Foundation::HWND, UI::WindowsAndMessaging::*},
    core::PCWSTR,
};

pub const QUIT_MENU_ID: usize = 0x6010;

pub fn localize_quit(hwnd: HWND, label: &str) {
    let label: Vec<_> = label.encode_utf16().chain([0]).collect();
    // SAFETY: The HWND is the resident panel's live STA window. Win32 owns the system menu
    // returned for that HWND and copies the terminated label synchronously.
    unsafe {
        let menu = GetSystemMenu(hwnd, false);
        if menu.is_invalid() {
            return;
        }
        let title = PCWSTR(label.as_ptr());
        if ModifyMenuW(
            menu,
            QUIT_MENU_ID as u32,
            MF_BYCOMMAND | MF_STRING,
            QUIT_MENU_ID,
            title,
        )
        .is_err()
        {
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
            let _ = AppendMenuW(menu, MF_STRING, QUIT_MENU_ID, title);
        }
    }
}
