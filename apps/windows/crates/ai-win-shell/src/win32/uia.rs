use windows::{
    Win32::{
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
            Variant::{VARIANT, VT_BOOL, VariantClear},
        },
        UI::Accessibility::{
            CUIAutomation8, IUIAutomation2, IUIAutomationElement, UIA_PROPERTY_ID,
        },
    },
    core::Result,
};

/// Creates a bounded in-process `CUIAutomation8` client on the caller's initialized MTA.
pub(crate) fn create_automation(
    connection_timeout_ms: u32,
    transaction_timeout_ms: u32,
) -> Result<IUIAutomation2> {
    // SAFETY: Caller has initialized a COM/WinRT MTA on this worker thread. CUIAutomation8 is
    // Windows' signed in-process UI Automation client; timeouts bound remote provider calls.
    unsafe {
        let automation: IUIAutomation2 =
            CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        automation.SetConnectionTimeout(connection_timeout_ms)?;
        automation.SetTransactionTimeout(transaction_timeout_ms)?;
        Ok(automation)
    }
}

/// Decodes a provider-supplied `VARIANT` under the strict Win32 `VARIANT_BOOL` contract:
/// `0` -> `Some(false)`, `-1` (`VARIANT_TRUE`) -> `Some(true)`, any other tag or value -> `None`.
/// Always clears `value` with `VariantClear`.
pub(crate) fn read_variant_bool(mut value: VARIANT) -> Option<bool> {
    // SAFETY: The provider returned an initialized VARIANT. Read boolVal only when vt == VT_BOOL,
    // and unconditionally release any owned VARIANT payload via VariantClear.
    unsafe {
        let inner = &*value.Anonymous.Anonymous;
        let decoded = if inner.vt == VT_BOOL {
            match inner.Anonymous.boolVal.0 {
                0 => Some(false),
                -1 => Some(true),
                _ => None,
            }
        } else {
            None
        };
        let _ = VariantClear(&mut value);
        decoded
    }
}

/// Reads an uncached explicit `VT_BOOL` UIA property without falling back to default values.
pub(crate) fn read_bool_property(
    element: &IUIAutomationElement,
    property: UIA_PROPERTY_ID,
) -> Result<Option<bool>> {
    // SAFETY: Caller owns the element on its MTA and queries only structural/protection metadata.
    let value = unsafe { element.GetCurrentPropertyValueEx(property, true)? };
    Ok(read_variant_bool(value))
}
