//! Canonical fail-closed foreground-target and input-desktop security guards shared across
//! `ai-win-shell` and `ai-win-driver` (`WTSSessionInfoEx`, `EqualSid`, `TokenIntegrityLevel`,
//! `TokenElevation`, `WDA_NONE`, and `Edit`/`RichEdit*` `ES_PASSWORD`).

use std::{
    mem::{MaybeUninit, size_of},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows::{
    Win32::{
        Foundation::{E_FAIL, ERROR_SUCCESS, GetLastError, HANDLE, HWND, SetLastError},
        Security::{
            EqualSid, GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, PSID,
            TOKEN_ELEVATION, TOKEN_INFORMATION_CLASS, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
            TOKEN_USER, TokenElevation, TokenIntegrityLevel, TokenUser,
        },
        System::{
            RemoteDesktop::{
                WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK, WTSActive, WTSFreeMemory, WTSINFOEXW,
                WTSQuerySessionInformationW, WTSSessionInfoEx,
            },
            StationsAndDesktops::{
                CloseDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS, GetProcessWindowStation,
                GetThreadDesktop, GetUserObjectInformationW, OpenInputDesktop, UOI_NAME,
            },
            Threading::{
                GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId, OpenProcess,
                OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
        UI::WindowsAndMessaging::{
            ES_PASSWORD, GUITHREADINFO, GWL_STYLE, GetClassNameW, GetGUIThreadInfo,
            GetWindowDisplayAffinity, GetWindowLongPtrW, GetWindowThreadProcessId,
            RealGetWindowClassW, WDA_NONE,
        },
    },
    core::{Error, PWSTR, Result},
};

/// Window display-affinity check failure categories.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DisplayProtection {
    Unavailable,
    Protected,
}

/// Checks fail-closed via `WTSSessionInfoEx` that the current session is active and unlocked
/// (`Level == 1`, `WTSActive`, `WTS_SESSIONSTATE_UNLOCK`).
pub fn session_unlocked() -> bool {
    let mut info = PWSTR::null();
    let mut bytes = 0;
    // SAFETY: WTS allocates a session-owned buffer for WTSSessionInfoEx; read the level-1 union
    // only after validating size and discriminator, then free it exactly once.
    unsafe {
        if WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut info,
            &mut bytes,
        )
        .is_err()
            || info.is_null()
        {
            return false;
        }
        let unlocked = bytes as usize >= size_of::<WTSINFOEXW>() && {
            let data = info.0.cast::<WTSINFOEXW>().read_unaligned();
            data.Level == 1
                && data.Data.WTSInfoExLevel1.SessionState == WTSActive
                && data.Data.WTSInfoExLevel1.SessionFlags as u32 == WTS_SESSIONSTATE_UNLOCK
        };
        WTSFreeMemory(info.0.cast());
        unlocked
    }
}

/// Returns `true` when the active input desktop can be opened and is named `"Default"`.
pub fn interactive_input_desktop() -> bool {
    // SAFETY: The input desktop handle is owned, queried into a stack buffer, and closed on all paths.
    unsafe {
        let Ok(desktop) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS)
        else {
            return false;
        };
        let name = user_object_name(HANDLE(desktop.0));
        let _ = CloseDesktop(desktop);
        name.is_some_and(|name| name.eq_ignore_ascii_case("Default"))
    }
}

/// Full fail-closed workstation check: unlocked session on `WinSta0` + `Default` thread and input desktops.
pub fn on_interactive_window_station_and_desktop() -> bool {
    if !session_unlocked() {
        return false;
    }
    // SAFETY: Process station and thread desktop handles are borrowed; input desktop is closed inside helper.
    unsafe {
        let Some(station) = GetProcessWindowStation()
            .ok()
            .and_then(|s| user_object_name(HANDLE(s.0)))
        else {
            return false;
        };
        let Some(current) = GetThreadDesktop(GetCurrentThreadId())
            .ok()
            .and_then(|d| user_object_name(HANDLE(d.0)))
        else {
            return false;
        };
        station.eq_ignore_ascii_case("WinSta0")
            && current.eq_ignore_ascii_case("Default")
            && interactive_input_desktop()
    }
}

fn user_object_name(handle: HANDLE) -> Option<String> {
    let mut buffer = [0u16; 256];
    // SAFETY: The handle is live for the call and buffer points to writable stack storage.
    unsafe {
        GetUserObjectInformationW(
            handle,
            UOI_NAME,
            Some(buffer.as_mut_ptr().cast()),
            size_of_val(&buffer) as u32,
            None,
        )
        .ok()?;
    }
    let end = buffer.iter().position(|&unit| unit == 0)?;
    String::from_utf16(&buffer[..end]).ok()
}

/// Checks whether `window` carries `WDA_NONE`, with an optional exemption when `window` belongs
/// to the current process (used by `keyboard_handoff` on Atd's own HUD surfaces).
pub fn display_affinity_allowed_with_own_pid(
    window: HWND,
    exempt_own_process: bool,
) -> std::result::Result<(), DisplayProtection> {
    if exempt_own_process {
        let mut pid = 0;
        // SAFETY: Read-only thread/PID lookup on an opaque HWND and current process ID.
        unsafe {
            let thread = GetWindowThreadProcessId(window, Some(&mut pid));
            if thread != 0 && pid == GetCurrentProcessId() {
                return Ok(());
            }
        }
    }
    let mut affinity = u32::MAX;
    // SAFETY: Query only; affinity is inspected only after Win32 reports success.
    unsafe { GetWindowDisplayAffinity(window, &mut affinity) }
        .map_err(|_| DisplayProtection::Unavailable)?;
    (affinity == WDA_NONE.0)
        .then_some(())
        .ok_or(DisplayProtection::Protected)
}

/// Checks whether a foreign window allows capture (`WDA_NONE`), failing closed when unknown.
pub fn display_affinity_allowed(window: HWND) -> std::result::Result<(), DisplayProtection> {
    display_affinity_allowed_with_own_pid(window, false)
}

/// Enforces `EqualSid` (`TokenUser`), `TokenIntegrityLevel <= own`, and `!target_elevated || own_elevated`.
pub fn check_process_tokens(process: HANDLE) -> Result<bool> {
    // SAFETY: GetCurrentProcess returns a pseudo-handle requiring no closing.
    let own = open_token(unsafe { GetCurrentProcess() })?;
    let peer = open_token(process)?;
    let own_user = token_info(&own, TokenUser)?;
    let peer_user = token_info(&peer, TokenUser)?;
    // SAFETY: Both TokenUser buffers keep their SID pointers valid for this comparison.
    unsafe { EqualSid(user_sid(&own_user), user_sid(&peer_user))? };
    Ok(integrity(&peer)? <= integrity(&own)? && (!elevated(&peer)? || elevated(&own)?))
}

/// Boolean wrapper over [`check_process_tokens`] failing closed on any token query or SID mismatch.
pub fn process_allowed_handle(process: HANDLE) -> bool {
    check_process_tokens(process).unwrap_or(false)
}

/// Opens `pid` with query-only rights and enforces [`process_allowed_handle`] (`true` for own PID).
pub fn process_allowed_pid(pid: u32) -> bool {
    // SAFETY: GetCurrentProcessId reads this process's PID without pointers.
    if pid == unsafe { GetCurrentProcessId() } {
        return true;
    }
    // SAFETY: Query-only handle with no inheritance, closed on drop via OwnedHandle.
    let Ok(raw) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else {
        return false;
    };
    // SAFETY: OpenProcess succeeded and returned an owned process handle.
    let process = unsafe { OwnedHandle::from_raw_handle(raw.0) };
    process_allowed_handle(HANDLE(process.as_raw_handle()))
}

/// Returns `Some(true)` if `control` is an `Edit` or `RichEdit*` control carrying `ES_PASSWORD`,
/// `Some(false)` if proven non-password, or `None` if metadata could not be verified (fail closed).
pub fn is_password_control(control: HWND) -> Option<bool> {
    if control.is_invalid() {
        return None;
    }
    let mut class = [0u16; 64];
    // SAFETY: Read-only class-name queries into writable stack buffers for an opaque HWND.
    let is_edit_family = unsafe {
        let len = usize::try_from(GetClassNameW(control, &mut class)).ok()?;
        if len == 0 {
            return None;
        }
        if is_edit_class(&class[..len]) {
            true
        } else {
            let mut real = [0u16; 64];
            let real_len = RealGetWindowClassW(control, &mut real) as usize;
            if real_len == 0 {
                return None;
            }
            is_edit_class(&real[..real_len])
        }
    };
    if !is_edit_family {
        return Some(false);
    }
    // SAFETY: Reset last-error before reading GWL_STYLE so an error returning 0 fails closed.
    let style = unsafe {
        SetLastError(ERROR_SUCCESS);
        let style = GetWindowLongPtrW(control, GWL_STYLE);
        if style == 0 && GetLastError() != ERROR_SUCCESS {
            return None;
        }
        style
    };
    Some(style & ES_PASSWORD as isize != 0)
}

/// Fail-closed native input predicate: returns `true` unless `control` is proven non-password.
pub fn native_input_blocked(control: HWND) -> bool {
    is_password_control(control) != Some(false)
}

fn is_edit_class(units: &[u16]) -> bool {
    let name = String::from_utf16_lossy(units).to_ascii_lowercase();
    name == "edit" || name.starts_with("richedit")
}

/// Inspects `thread`'s focused control via `GetGUIThreadInfo`, returning `Some(false)` only when
/// no control is focused or the focused control is proven non-password.
pub fn thread_focus_is_password(thread: u32) -> Option<bool> {
    let mut gui = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: Initialized output structure for a read-only GUI thread metadata query.
    unsafe { GetGUIThreadInfo(thread, &mut gui) }.ok()?;
    if gui.hwndFocus.is_invalid() {
        return Some(false);
    }
    is_password_control(gui.hwndFocus)
}

fn open_token(process: HANDLE) -> Result<OwnedHandle> {
    // SAFETY: OpenProcessToken initializes the output handle on success and transfers ownership.
    unsafe {
        let mut handle = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut handle)?;
        Ok(OwnedHandle::from_raw_handle(handle.0))
    }
}

fn token_info(token: &OwnedHandle, class: TOKEN_INFORMATION_CLASS) -> Result<Box<[usize]>> {
    // SAFETY: First call queries required size; second fills a natively aligned heap buffer
    // that stays pinned while internal SID pointers are inspected.
    unsafe {
        let mut bytes = 0;
        let handle = HANDLE(token.as_raw_handle());
        let _ = GetTokenInformation(handle, class, None, 0, &mut bytes);
        if bytes == 0 || bytes > 65_536 {
            return Err(Error::from_hresult(E_FAIL));
        }
        let mut buffer =
            vec![0_usize; (bytes as usize).div_ceil(size_of::<usize>())].into_boxed_slice();
        GetTokenInformation(
            handle,
            class,
            Some(buffer.as_mut_ptr().cast()),
            bytes,
            &mut bytes,
        )?;
        Ok(buffer)
    }
}

fn integrity(token: &OwnedHandle) -> Result<u32> {
    let info = token_info(token, TokenIntegrityLevel)?;
    // SAFETY: TokenIntegrityLevel returns TOKEN_MANDATORY_LABEL holding a valid SID within info.
    unsafe {
        let sid = (*info.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        if sid.is_invalid() {
            return Err(Error::from_hresult(E_FAIL));
        }
        let count = *GetSidSubAuthorityCount(sid);
        if count == 0 {
            return Err(Error::from_hresult(E_FAIL));
        }
        Ok(*GetSidSubAuthority(sid, u32::from(count - 1)))
    }
}

fn elevated(token: &OwnedHandle) -> Result<bool> {
    let mut data = MaybeUninit::<TOKEN_ELEVATION>::uninit();
    // SAFETY: TokenElevation writes TOKEN_ELEVATION completely before reporting success.
    unsafe {
        GetTokenInformation(
            HANDLE(token.as_raw_handle()),
            TokenElevation,
            Some(data.as_mut_ptr().cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut 0,
        )?;
        Ok(data.assume_init().TokenIsElevated != 0)
    }
}

fn user_sid(info: &[usize]) -> PSID {
    // SAFETY: Callers pass only a successful TokenUser buffer kept alive across the SID read.
    unsafe { (*info.as_ptr().cast::<TOKEN_USER>()).User.Sid }
}
