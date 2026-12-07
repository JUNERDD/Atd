use super::super::{apps::target::Window, choice};
use windows::Win32::Foundation::HWND;

pub(super) fn choose(
    owner: HWND,
    windows: &[Window],
    foreground: bool,
    stop: &dyn Fn() -> bool,
) -> Option<usize> {
    let titles = windows.iter().map(|w| w.title.clone()).collect::<Vec<_>>();
    choice::choose(
        owner,
        "Atd — Choose a window",
        if foreground {
            "Allow Atd to observe this window and use its controls, keyboard and pointer for up to ten minutes. Close the computer monitor to stop."
        } else {
            "Allow Atd to observe this window and use its background controls for up to ten minutes. Close the computer monitor to stop."
        },
        &titles,
        stop,
    )
}
