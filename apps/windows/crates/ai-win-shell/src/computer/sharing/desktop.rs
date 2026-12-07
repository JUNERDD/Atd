pub(crate) fn interactive() -> bool {
    ai_win_platform::target_guard::session_unlocked()
        && ai_win_platform::target_guard::interactive_input_desktop()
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
