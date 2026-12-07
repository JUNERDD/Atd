use super::super::{
    Uia,
    protection::{NativePathError, native_path},
};
use super::{
    snapshot_runtime::cached_runtime_id,
    snapshot_scan::{Candidate, SCOPE_PROPERTIES},
    snapshot_scope::Metadata,
};
use ai_win_driver_kit::{DriverElement, DriverRect};
use std::ffi::c_void;
use windows::{
    Win32::{
        Foundation::{E_FAIL, HWND, VARIANT_FALSE, VARIANT_TRUE},
        System::Variant::VT_BOOL,
        UI::Accessibility::*,
    },
    core::{BSTR, IUnknown, Interface},
};

pub(super) const EDITABLE: &str = "AXEditableTextDescendant";

pub(super) struct Sample {
    identifier: BSTR,
    label: BSTR,
}

pub(super) struct Descriptors {
    cache: IUIAutomationCacheRequest,
    window: HWND,
    pid: u32,
}

impl Descriptors {
    pub(super) fn new(uia: &Uia, window: HWND, pid: u32) -> windows::core::Result<Self> {
        // SAFETY: The one-element cache lives on the initialized UIA apartment. Strings
        // are staged separately from the metadata-only raw trees.
        unsafe {
            let cache = uia.automation.CreateCacheRequest()?;
            cache.SetTreeScope(TreeScope_Element)?;
            for &property in SCOPE_PROPERTIES {
                cache.AddProperty(property)?;
            }
            cache.AddProperty(UIA_NamePropertyId)?;
            cache.AddProperty(UIA_AutomationIdPropertyId)?;
            Ok(Self { cache, window, pid })
        }
    }

    pub(super) fn metadata(
        &self,
        sample: &IUIAutomationElement,
    ) -> windows::core::Result<Option<Metadata>> {
        // SAFETY: Inspect only cached structural, ownership and protection fields.
        unsafe {
            let pid = u32::try_from(sample.CachedProcessId()?)
                .ok()
                .filter(|pid| *pid != 0)
                .ok_or_else(incomplete)?;
            if pid != self.pid || password(sample)? {
                return Ok(None);
            }
            let owner_path = match native_path(sample.CachedNativeWindowHandle()?, self.window, pid)
            {
                Ok(path) => path.into_iter().map(|window| window.0.addr()).collect(),
                Err(NativePathError::Protected) => return Ok(None),
                Err(_) => return Err(incomplete()),
            };
            let kind = sample.CachedControlType()?;
            if kind.0 == 0 {
                return Err(incomplete());
            }
            Ok(Some(Metadata {
                pid,
                owner_path,
                kind: kind.0,
                editable: kind == UIA_EditControlTypeId
                    || bool::try_from(
                        &sample.GetCachedPropertyValue(UIA_IsValuePatternAvailablePropertyId)?,
                    )?
                    || bool::try_from(
                        &sample.GetCachedPropertyValue(UIA_IsTextEditPatternAvailablePropertyId)?,
                    )?,
                offscreen: sample.CachedIsOffscreen()?.as_bool(),
                control: sample.CachedIsControlElement()?.as_bool(),
            }))
        }
    }

    pub(super) fn sample(&self, candidate: &Candidate) -> windows::core::Result<Option<Sample>> {
        if candidate.editable
            && candidate.metadata.owner_path.is_empty()
            && candidate.metadata.kind != UIA_EditControlTypeId.0
        {
            // A windowless text descendant of an edit can expose its buffer as its name.
            return Ok(None);
        }
        // SAFETY: Only previously validated elements are nominated for the one-element
        // cache refresh. Keep its strings opaque until the second raw tree is validated.
        let strings = unsafe { candidate.element.BuildUpdatedCache(&self.cache)? };
        if self.metadata(&strings)?.as_ref() != Some(&candidate.metadata)
            || cached_runtime_id(&strings)? != candidate.id
        {
            return Err(incomplete());
        }
        // SAFETY: The strings are cached on a corroborated leaf. Copy only bounded opaque
        // BSTRs and release the COM cache before continuing to the next leaf.
        let sample = unsafe {
            Sample {
                identifier: strings.CachedAutomationId()?,
                label: strings.CachedName()?,
            }
        };
        if sample.identifier.len() > 1024 || sample.label.len() > 1024 {
            return Err(incomplete());
        }
        Ok(Some(sample))
    }
}

fn password(element: &IUIAutomationElement) -> windows::core::Result<bool> {
    // SAFETY: Inspect the exact variant type. A missing protection property must not be
    // interpreted as a negative result for the provider.
    unsafe {
        let value = element.GetCachedPropertyValueEx(UIA_IsPasswordPropertyId, true)?;
        let value = &*value.Anonymous.Anonymous;
        if value.vt != VT_BOOL {
            return Err(incomplete());
        }
        match value.Anonymous.boolVal {
            VARIANT_FALSE => Ok(false),
            VARIANT_TRUE => Ok(true),
            _ => Err(incomplete()),
        }
    }
}

pub(super) fn describe(
    candidate: &Candidate,
    sample: Option<Sample>,
    index: usize,
    parent_index: Option<usize>,
) -> windows::core::Result<DriverElement> {
    // SAFETY: The caller corroborated the raw path before exposing any cached descriptor.
    // These cache reads make no additional live UIA query and never retrieve a value.
    unsafe {
        let (identifier, label) = match sample {
            Some(strings) => (bounded(strings.identifier)?, bounded(strings.label)?),
            None => (None, None),
        };
        let element = &candidate.element;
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
        Ok(DriverElement {
            index,
            parent_index,
            role: role(kind).into(),
            subrole: candidate.editable.then(|| EDITABLE.into()),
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
        })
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
