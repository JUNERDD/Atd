use windows::{
    Win32::{
        Foundation::HANDLE,
        System::{RemoteDesktop::*, StationsAndDesktops::*},
    },
    core::PWSTR,
};

pub(crate) fn interactive() -> bool {
    // SAFETY: WTS allocates and sizes its own result; copy only level 1 before freeing it.
    unsafe {
        let mut buf = PWSTR::null();
        let mut bytes = 0;
        if WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut buf,
            &mut bytes,
        )
        .is_err()
        {
            return false;
        }
        let unlocked = !buf.is_null() && bytes as usize >= size_of::<WTSINFOEXW>() && {
            let info = buf.0.cast::<WTSINFOEXW>().read_unaligned();
            info.Level == 1
                && info.Data.WTSInfoExLevel1.SessionState == WTSActive
                && info.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_UNLOCK as i32
        };
        WTSFreeMemory(buf.0.cast());
        if !unlocked {
            return false;
        }
        let Ok(desk) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS)
        else {
            return false;
        };
        let mut name = [0u16; 64];
        let mut used = 0;
        let normal = GetUserObjectInformationW(
            HANDLE(desk.0),
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            Some(&mut used),
        )
        .is_ok()
            && name.iter().position(|c| *c == 0).is_some_and(|n| {
                String::from_utf16_lossy(&name[..n]).eq_ignore_ascii_case("Default")
            });
        let _ = CloseDesktop(desk);
        normal
    }
}

/// Check protection metadata on the focused control and its raw ancestors. No field values are read.
pub(crate) fn capture_allowed() -> bool {
    use windows::Win32::{
        Foundation::VARIANT_FALSE,
        System::{Com::*, Variant::VT_BOOL},
        UI::Accessibility::*,
    };
    fn focus() -> windows::core::Result<bool> {
        // SAFETY: called in the coordinator apartment, with bounded provider calls and no value reads.
        unsafe {
            let uia: IUIAutomation2 =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
            uia.SetConnectionTimeout(200)?;
            uia.SetTransactionTimeout(200)?;
            let end = std::time::Instant::now() + std::time::Duration::from_millis(750);
            let root = uia.GetRootElement()?;
            let walker = uia.RawViewWalker()?;
            let mut element = uia.GetFocusedElement()?;
            for _ in 0..64 {
                if std::time::Instant::now() >= end {
                    return Ok(false);
                }
                let password = element.GetCurrentPropertyValueEx(UIA_IsPasswordPropertyId, true)?;
                let password = &*password.Anonymous.Anonymous;
                if password.vt != VT_BOOL || password.Anonymous.boolVal != VARIANT_FALSE {
                    return Ok(false);
                }
                if uia.CompareElements(&element, &root)?.as_bool() {
                    return Ok(true);
                }
                element = walker.GetParentElement(&element)?;
            }
            Ok(false)
        }
    }
    interactive() && focus().unwrap_or(false)
}
