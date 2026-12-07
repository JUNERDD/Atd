use super::{
    Failure,
    ancestry::{Ancestry, TextKind},
    worker::Request,
};
use windows::Win32::{
    System::{
        Variant::{VARIANT, VT_BOOL, VariantClear},
        WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    },
    UI::Accessibility::{
        IUIAutomation2, IUIAutomationElement, IUIAutomationTextPattern, IUIAutomationTextPattern2,
        IUIAutomationTextRange, IUIAutomationTextRangeArray, UIA_TextPattern2Id, UIA_TextPatternId,
    },
};

const MAX_EMBEDDED_NODES: i32 = 20;

pub(super) struct Mta;

impl Mta {
    pub(super) fn enter() -> Result<Self, Failure> {
        // SAFETY: The dedicated thread initializes both COM and WinRT in its MTA.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| Failure::Unavailable)?;
        Ok(Self)
    }
}

impl Drop for Mta {
    fn drop(&mut self) {
        // SAFETY: The owning MTA drops all UIA references before balancing RoInitialize.
        unsafe { RoUninitialize() };
    }
}

pub(super) fn focused(
    automation: &IUIAutomation2,
    request: &Request,
) -> Result<IUIAutomationElement, Failure> {
    Ok(Ancestry::bind(automation, request)?.focus)
}

pub(super) fn verify_focused(
    automation: &IUIAutomation2,
    request: &Request,
    expected: &IUIAutomationElement,
) -> Result<(), Failure> {
    Ancestry::bind(automation, request)?.require_current(expected)
}

pub(super) fn text_kind(
    automation: &IUIAutomation2,
    request: &Request,
    expected: &IUIAutomationElement,
) -> Result<TextKind, Failure> {
    let proof = Ancestry::bind(automation, request)?;
    proof.require_current(expected)?;
    proof.text_kind()
}

pub(super) fn reject_non_edit_et(
    automation: &IUIAutomation2,
    request: &Request,
    element: &IUIAutomationElement,
) -> Result<(), Failure> {
    if super::wps_adapter::Wps::is_spreadsheet(request)
        && !text_kind(automation, request, element)?.permits_uia(true)
    {
        return Err(Failure::NoSelection);
    }
    Ok(())
}

pub(super) fn same_element(
    automation: &IUIAutomation2,
    request: &Request,
    expected: &IUIAutomationElement,
    actual: &IUIAutomationElement,
) -> Result<(), Failure> {
    request.live()?;
    // SAFETY: Both references and the UIA client remain on their owning MTA.
    if !unsafe { automation.CompareElements(expected, actual) }.is_ok_and(|same| same.as_bool()) {
        return Err(Failure::TargetChanged);
    }
    Ok(())
}

pub(super) fn selection(
    element: &IUIAutomationElement,
    request: &Request,
) -> Result<IUIAutomationTextRangeArray, Failure> {
    request.live()?;
    // SAFETY: These UIA interfaces are used only on the established MTA and do not read values.
    let extended =
        unsafe { element.GetCurrentPatternAs::<IUIAutomationTextPattern2>(UIA_TextPattern2Id) };
    request.live()?;
    // SAFETY: Only the focused element's selected text ranges are requested. No ValuePattern or
    // document-wide pattern is read, including when the focused provider does not support Text.
    let ranges = unsafe {
        match extended {
            Ok(pattern) => pattern.GetSelection(),
            Err(_) => element
                .GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                .and_then(|pattern| {
                    if request.live().is_err() {
                        return Err(windows::Win32::Foundation::E_ABORT.into());
                    }
                    pattern.GetSelection()
                }),
        }
    };
    request.live()?;
    ranges.map_err(|_| Failure::NoSelection)
}

pub(super) fn verify_range(
    automation: &IUIAutomation2,
    range: &IUIAutomationTextRange,
    request: &Request,
) -> Result<(), Failure> {
    verify_range_for(automation, range, request, None)
}

pub(super) fn verify_range_for(
    automation: &IUIAutomation2,
    range: &IUIAutomationTextRange,
    request: &Request,
    focus: Option<&IUIAutomationElement>,
) -> Result<(), Failure> {
    let proof = Ancestry::bind(automation, request)?;
    if let Some(focus) = focus {
        proof.require_current(focus)?;
    }
    // SAFETY: The range and UIA proof belong to the same MTA. Inspect metadata only.
    let enclosing = unsafe { range.GetEnclosingElement() }.map_err(|_| Failure::Protected)?;
    proof.containing(&enclosing, &proof.focus)?;
    request.live()?;
    // SAFETY: This inspects range metadata only, before asking its provider for any text.
    let nodes = unsafe { range.GetChildren() }.map_err(|_| Failure::Protected)?;
    request.live()?;
    // SAFETY: The bounded range owns its returned element array.
    let len = unsafe { nodes.Length() }.map_err(|_| Failure::Protected)?;
    if !(0..=MAX_EMBEDDED_NODES).contains(&len) {
        return Err(Failure::Protected);
    }
    for index in 0..len {
        request.live()?;
        // SAFETY: The index is inside the reported element array.
        let embedded = unsafe { nodes.GetElement(index) }.map_err(|_| Failure::Protected)?;
        proof.containing(&embedded, &enclosing)?;
    }
    proof.fresh()
}

pub(super) fn explicit_false(mut value: VARIANT) -> bool {
    // SAFETY: The COM result is initialized. Only read the BOOL union member when its tag
    // identifies VT_BOOL. VariantClear also releases an unknown/interface-valued result.
    unsafe {
        let inner = &*value.Anonymous.Anonymous;
        let result = inner.vt == VT_BOOL && inner.Anonymous.boolVal.0 == 0;
        let _ = VariantClear(&mut value);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::ManuallyDrop;
    use windows::Win32::{
        Foundation::VARIANT_BOOL,
        System::Variant::{VARIANT_0, VARIANT_0_0, VARIANT_0_0_0},
    };

    fn protected(value: i16) -> VARIANT {
        VARIANT {
            Anonymous: VARIANT_0 {
                Anonymous: ManuallyDrop::new(VARIANT_0_0 {
                    vt: VT_BOOL,
                    Anonymous: VARIANT_0_0_0 {
                        boolVal: VARIANT_BOOL(value),
                    },
                    ..Default::default()
                }),
            },
        }
    }

    #[test]
    fn only_explicit_provider_false_admits_unprotected_data() {
        assert!(explicit_false(protected(0)));
        assert!(!explicit_false(protected(-1)));
        assert!(!explicit_false(protected(1)));
        assert!(!explicit_false(VARIANT::default()));
    }
}
