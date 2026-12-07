use super::super::{
    Uia,
    protection::{NativePathError, native_path},
};
use ai_win_driver_kit::{DriverElement, DriverRect};
use std::ffi::c_void;
use windows::{
    Win32::{
        Foundation::{E_FAIL, HWND},
        UI::Accessibility::*,
    },
    core::{BSTR, IUnknown, Interface},
};

pub(super) const EDITABLE: &str = "AXEditableTextDescendant";

pub(super) struct Descriptors {
    cache: IUIAutomationCacheRequest,
    window: HWND,
    pid: u32,
}

impl Descriptors {
    pub(super) fn new(uia: &Uia, window: HWND, pid: u32) -> windows::core::Result<Self> {
        // SAFETY: Prepare a one-element cache on the initialized UIA apartment. Descriptive
        // strings never appear in the raw subtree request, which also sees protected branches.
        unsafe {
            let cache = uia.automation.CreateCacheRequest()?;
            cache.SetTreeScope(TreeScope_Element)?;
            for property in [
                UIA_NamePropertyId,
                UIA_AutomationIdPropertyId,
                UIA_ProcessIdPropertyId,
                UIA_IsPasswordPropertyId,
                UIA_NativeWindowHandlePropertyId,
            ] {
                cache.AddProperty(property)?;
            }
            Ok(Self { cache, window, pid })
        }
    }

    pub(super) fn in_unprotected_scope(
        &self,
        sample: &IUIAutomationElement,
    ) -> windows::core::Result<bool> {
        // SAFETY: Inspect only cached, non-content flags. The raw subtree traversal stops at
        // excluded ancestors, including raw ancestors projected out of the control view.
        unsafe {
            let pid = sample.CachedProcessId()?;
            if pid <= 0 {
                return Err(incomplete());
            }
            if pid as u32 != self.pid || sample.CachedIsPassword()?.as_bool() {
                return Ok(false);
            }
            match native_path(sample.CachedNativeWindowHandle()?, self.window, self.pid) {
                Ok(_) => Ok(true),
                Err(NativePathError::Protected) => Ok(false),
                Err(_) => Err(incomplete()),
            }
        }
    }

    pub(super) fn editable(sample: &IUIAutomationElement) -> windows::core::Result<bool> {
        // SAFETY: The control type and potential pattern handles are structural cache entries.
        unsafe {
            Ok(sample.CachedControlType()? == UIA_EditControlTypeId
                || has_pattern(sample, UIA_ValuePatternId)?
                || has_pattern(sample, UIA_TextEditPatternId)?)
        }
    }
}

pub(super) fn describe(
    descriptors: &Descriptors,
    element: &IUIAutomationElement,
    index: usize,
    parent_index: Option<usize>,
    editable: bool,
) -> windows::core::Result<Option<DriverElement>> {
    // SAFETY: The raw path has already passed metadata protection checks. Cache Name and
    // AutomationID together only for that element, with fresh identity/protection flags;
    // do not extract strings from a refreshed sample that is protected or changed ownership.
    unsafe {
        let strings = element.BuildUpdatedCache(&descriptors.cache)?;
        if !descriptors.in_unprotected_scope(&strings)? {
            return Ok(None);
        }
        if strings.CachedNativeWindowHandle()? != element.CachedNativeWindowHandle()? {
            return Err(incomplete());
        }
        let identifier = bounded(strings.CachedAutomationId()?)?;
        let label = bounded(strings.CachedName()?)?;
        let mut actions = Vec::new();
        for (pattern, action) in [
            (UIA_InvokePatternId, "AXPress"),
            (UIA_TogglePatternId, "AXPress"),
            (UIA_SelectionItemPatternId, "AXPick"),
            (UIA_ExpandCollapsePatternId, "AXShowAlternateUI"),
            (UIA_RangeValuePatternId, "AXIncrement"),
            (UIA_RangeValuePatternId, "AXDecrement"),
            (UIA_ScrollItemPatternId, "AXScrollToVisible"),
            (UIA_ScrollPatternId, "AXScrollDownByPage"),
        ] {
            if has_pattern(element, pattern)? && !actions.iter().any(|entry| entry == action) {
                actions.push(action.into());
            }
        }
        let settable_attributes = if has_pattern(element, UIA_ValuePatternId)? {
            vec!["AXValue".into()]
        } else {
            Vec::new()
        };
        let rectangle = element.CachedBoundingRectangle()?;
        let kind = element.CachedControlType()?;
        let offscreen = element.CachedIsOffscreen()?.as_bool();
        if kind.0 == 0
            || rectangle.right < rectangle.left
            || rectangle.bottom < rectangle.top
            || (kind == UIA_TextControlTypeId
                && !offscreen
                && (rectangle.right == rectangle.left || rectangle.bottom == rectangle.top))
        {
            return Err(incomplete());
        }
        let frame = DriverRect {
            x: f64::from(rectangle.left),
            y: f64::from(rectangle.top),
            width: f64::from(rectangle.right) - f64::from(rectangle.left),
            height: f64::from(rectangle.bottom) - f64::from(rectangle.top),
        };
        Ok(Some(DriverElement {
            index,
            parent_index,
            role: role(kind).into(),
            subrole: editable.then(|| EDITABLE.into()),
            identifier,
            label,
            value: None,
            value_truncated: false,
            enabled: Some(element.CachedIsEnabled()?.as_bool()),
            focused: Some(element.CachedHasKeyboardFocus()?.as_bool()),
            offscreen: Some(offscreen),
            frame: Some(frame),
            actions,
            settable_attributes,
        }))
    }
}

fn has_pattern(
    element: &IUIAutomationElement,
    pattern: UIA_PATTERN_ID,
) -> windows::core::Result<bool> {
    // SAFETY: This is the documented GetCachedPattern ABI. The out pointer starts null,
    // and Windows transfers one IUnknown reference when it supplies a cached pattern.
    unsafe {
        let mut result: *mut c_void = std::ptr::null_mut();
        let status = (element.vtable().GetCachedPattern)(element.as_raw(), pattern, &mut result);
        if status.0 as u32 == UIA_E_NOTSUPPORTED {
            return Ok(false);
        }
        status.ok()?;
        if result.is_null() {
            return Ok(false);
        }
        drop(IUnknown::from_raw(result));
        Ok(true)
    }
}

fn bounded(text: BSTR) -> windows::core::Result<Option<String>> {
    let text = String::from_utf16(&text).map_err(|_| incomplete())?;
    if text.chars().take(513).count() > 512 {
        return Err(incomplete());
    }
    Ok((!text.is_empty()).then_some(text))
}

pub(super) fn incomplete() -> windows::core::Error {
    windows::core::Error::from_hresult(E_FAIL)
}

fn role(kind: UIA_CONTROLTYPE_ID) -> &'static str {
    match kind {
        k if k == UIA_WindowControlTypeId => "AXWindow",
        k if k == UIA_ButtonControlTypeId || k == UIA_SplitButtonControlTypeId => "AXButton",
        k if k == UIA_EditControlTypeId => "AXTextField",
        k if k == UIA_TextControlTypeId => "AXStaticText",
        k if k == UIA_CheckBoxControlTypeId => "AXCheckBox",
        k if k == UIA_RadioButtonControlTypeId => "AXRadioButton",
        k if k == UIA_ComboBoxControlTypeId => "AXComboBox",
        k if k == UIA_ListControlTypeId => "AXList",
        k if k == UIA_ListItemControlTypeId || k == UIA_TreeItemControlTypeId => "AXRow",
        k if k == UIA_TabControlTypeId => "AXTabGroup",
        k if k == UIA_TabItemControlTypeId => "AXRadioButton",
        k if k == UIA_MenuControlTypeId => "AXMenu",
        k if k == UIA_MenuItemControlTypeId => "AXMenuItem",
        k if k == UIA_MenuBarControlTypeId => "AXMenuBar",
        k if k == UIA_ScrollBarControlTypeId => "AXScrollBar",
        k if k == UIA_SliderControlTypeId => "AXSlider",
        k if k == UIA_HyperlinkControlTypeId => "AXLink",
        _ => "AXGroup",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_descriptors_are_known_empty_but_oversized_text_cannot_be_proof() {
        assert_eq!(bounded(BSTR::new()).unwrap(), None);
        assert_eq!(
            bounded(BSTR::from("ordinary")).unwrap().as_deref(),
            Some("ordinary")
        );
        assert!(bounded(BSTR::from("a".repeat(513))).is_err());
    }
}
