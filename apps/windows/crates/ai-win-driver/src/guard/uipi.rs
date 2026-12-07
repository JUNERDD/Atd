use windows::Win32::Foundation::HANDLE;

pub(super) fn allowed(process: HANDLE) -> windows::core::Result<bool> {
    ai_win_platform::target_guard::check_process_tokens(process)
}
