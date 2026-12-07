use super::super::{Uia, protection::native_password};
use ai_win_driver_kit::{DriverElement, DriverRect};
use std::ffi::c_void;
use windows::{
    Win32::{
        Foundation::E_FAIL,
        UI::{
            Accessibility::*,
            WindowsAndMessaging::{GetClassNameW, GetWindowThreadProcessId},
        },
    },
    core::{BSTR, IUnknown, Interface},
};

pub(super) struct Ancestry<'a> {
    uia: &'a Uia,
    root: IUIAutomationElement,
    walker: IUIAutomationTreeWalker,
    pid: i32,
}

impl<'a> Ancestry<'a> {
    pub(super) fn new(
        uia: &'a Uia,
        root: IUIAutomationElement,
        pid: i32,
    ) -> windows::core::Result<Self> {
        // SAFETY: Only read live ancestry on the initialized original COM apartment. A raw
        // walker also sees the containers omitted by the control-view cache.
        let walker = unsafe { uia.automation.RawViewWalker()? };
        Ok(Self {
            uia,
            root,
            walker,
            pid,
        })
    }

    pub(super) fn inspect(&self, element: &IUIAutomationElement) -> windows::core::Result<bool> {
        // SAFETY: These are live Windows/UIA metadata queries; no labels or contents are read.
        unsafe {
            let mut current = element.clone();
            for _ in 0..64 {
                let pid = current.CurrentProcessId()?;
                if pid <= 0 {
                    return Err(incomplete());
                }
                if pid != self.pid || current.CurrentIsPassword()?.as_bool() {
                    return Ok(false);
                }
                let hwnd = current.CurrentNativeWindowHandle()?;
                if !hwnd.0.is_null() {
                    if native_password(hwnd) {
                        return Ok(false);
                    }
                    let mut native_pid = 0;
                    let mut class = [0; 64];
                    if GetWindowThreadProcessId(hwnd, Some(&mut native_pid)) == 0
                        || GetClassNameW(hwnd, &mut class) == 0
                    {
                        return Err(incomplete());
                    }
                    if native_pid != self.pid as u32 {
                        return Ok(false);
                    }
                }
                if self
                    .uia
                    .automation
                    .CompareElements(&current, &self.root)?
                    .as_bool()
                {
                    return Ok(true);
                }
                current = self.walker.GetParentElement(&current)?;
            }
        }
        Err(incomplete())
    }
}

pub(super) fn describe(
    ancestry: &Ancestry<'_>,
    element: &IUIAutomationElement,
    index: usize,
    parent_index: Option<usize>,
) -> windows::core::Result<Option<DriverElement>> {
    // SAFETY: Request metadata only after a complete raw ancestor check. Repeat the check
    // between descriptor reads and again before their contents are published.
    unsafe {
        if !ancestry.inspect(element)? {
            return Ok(None);
        }
        let identifier = bounded(element.CurrentAutomationId()?)?;
        if !ancestry.inspect(element)? {
            return Ok(None);
        }
        let label = bounded(element.CurrentName()?)?;
        if !ancestry.inspect(element)? {
            return Ok(None);
        }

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
            subrole: None,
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
