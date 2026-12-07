use super::{snapshot_element::incomplete, snapshot_scope::RuntimeId};
use windows::Win32::{
    System::{
        Ole::{
            SafeArrayGetDim, SafeArrayGetElement, SafeArrayGetElemsize, SafeArrayGetLBound,
            SafeArrayGetUBound, SafeArrayGetVartype,
        },
        Variant::{VT_ARRAY, VT_I4},
    },
    UI::Accessibility::{IUIAutomationElement, UIA_RuntimeIdPropertyId},
};

pub(super) fn cached_runtime_id(
    element: &IUIAutomationElement,
) -> windows::core::Result<RuntimeId> {
    // SAFETY: The property is cached and the owned VARIANT keeps its SAFEARRAY live. Check
    // the exact type and extent before asking OLE to copy each integer into local storage.
    unsafe {
        let value = element.GetCachedPropertyValueEx(UIA_RuntimeIdPropertyId, true)?;
        let value = &*value.Anonymous.Anonymous;
        if value.vt.0 != (VT_ARRAY.0 | VT_I4.0) {
            return Err(incomplete());
        }
        let array = value.Anonymous.parray;
        if array.is_null()
            || SafeArrayGetDim(array) != 1
            || SafeArrayGetElemsize(array) as usize != size_of::<i32>()
            || SafeArrayGetVartype(array)? != VT_I4
        {
            return Err(incomplete());
        }
        let lower = SafeArrayGetLBound(array, 1)?;
        let upper = SafeArrayGetUBound(array, 1)?;
        let distance = upper.checked_sub(lower).ok_or_else(incomplete)?;
        if !(0..32).contains(&distance) {
            return Err(incomplete());
        }
        let mut id = Vec::with_capacity(distance as usize + 1);
        for index in lower..=upper {
            let mut unit = 0i32;
            SafeArrayGetElement(array, &index, (&raw mut unit).cast())?;
            id.push(unit);
        }
        Ok(id)
    }
}
