use super::{Uia, protection::visible_password, require_unprotected, unavailable};
use crate::guard::Operation;
use ai_win_driver_kit::{
    DriverElement, DriverFailure, DriverRect, DriverRefusalCode as Code, DriverSnapshotResult,
};
use windows::{
    Win32::{Foundation::HWND, System::Variant::VARIANT, UI::Accessibility::*},
    core::BSTR,
};

const PROPERTIES: &[UIA_PROPERTY_ID] = &[
    UIA_ProcessIdPropertyId,
    UIA_ControlTypePropertyId,
    UIA_BoundingRectanglePropertyId,
    UIA_IsEnabledPropertyId,
    UIA_HasKeyboardFocusPropertyId,
    UIA_IsPasswordPropertyId,
];

const PATTERNS: &[UIA_PATTERN_ID] = &[
    UIA_InvokePatternId,
    UIA_SelectionItemPatternId,
    UIA_TogglePatternId,
    UIA_ValuePatternId,
    UIA_ExpandCollapsePatternId,
    UIA_RangeValuePatternId,
    UIA_ScrollItemPatternId,
    UIA_ScrollPatternId,
    UIA_TextPatternId,
    UIA_WindowPatternId,
];

impl Uia {
    pub(crate) fn snapshot(
        &mut self,
        operation: &Operation<'_>,
        generation: u64,
        element_limit: i64,
        depth_limit: i64,
    ) -> Result<DriverSnapshotResult, DriverFailure> {
        self.snapshot.clear();
        self.snapshot_focus = None;
        self.snapshot_number = self
            .snapshot_number
            .checked_add(1)
            .ok_or_else(unavailable)?;
        self.snapshot_id = format!("w{generation}s{}", self.snapshot_number);
        let root = self
            .cached_tree(operation.target.hwnd)
            .map_err(|_| unavailable())?;
        operation.check()?;
        let mut elements = Vec::new();
        let mut traversal = Traversal {
            pid: operation.target.wire.pid as i32,
            limit: element_limit.clamp(1, 1200) as usize,
            depth: depth_limit.clamp(0, 32) as usize,
            truncated: false,
        };
        traversal.visit(operation, root, None, 0, &mut elements, &mut self.snapshot)?;
        operation.check()?;
        if elements.is_empty() {
            return Err(unavailable());
        }
        let mut focused = elements
            .iter()
            .filter(|element| element.focused == Some(true));
        if let Some(element) = focused.next()
            && focused.next().is_none()
        {
            self.snapshot_focus = Some(element.index);
        }
        Ok(DriverSnapshotResult {
            snapshot_id: self.snapshot_id.clone(),
            target: operation.target.wire,
            window_title: elements.first().and_then(|element| element.label.clone()),
            elements,
            truncated: traversal.truncated,
            degraded_reason: None,
        })
    }

    fn cached_tree(&self, hwnd: HWND) -> windows::core::Result<IUIAutomationElement> {
        // SAFETY: All handles and COM interfaces are used in the worker's apartment. The cache
        // requests only structural descriptors, protection flags and pattern handles.
        unsafe {
            let cache = self.automation.CreateCacheRequest()?;
            cache.SetTreeScope(TreeScope_Subtree)?;
            cache.SetTreeFilter(&self.automation.ControlViewCondition()?)?;
            for &property in PROPERTIES {
                cache.AddProperty(property)?;
            }
            for &pattern in PATTERNS {
                cache.AddPattern(pattern)?;
            }
            self.automation.ElementFromHandleBuildCache(hwnd, &cache)
        }
    }

    pub(crate) fn require_clear_capture(&self, hwnd: HWND) -> Result<(), DriverFailure> {
        self.require_unprotected_focus()?;
        // SAFETY: Query the selected root for presence of the password flag only. No protected
        // content or tree values are inspected. Failure of the provider blocks capture.
        let count = unsafe {
            let root = self
                .automation
                .ElementFromHandle(hwnd)
                .map_err(|_| unavailable())?;
            let condition = self
                .automation
                .CreatePropertyCondition(UIA_IsPasswordPropertyId, &VARIANT::from(true))
                .map_err(|_| unavailable())?;
            root.FindAll(TreeScope_Subtree, &condition)
                .and_then(|elements| elements.Length())
                .map_err(|_| unavailable())?
        };
        if count != 0 || visible_password(hwnd) {
            return Err(DriverFailure::new(
                Code::SecureInput,
                "The selected window contains protected UI",
            ));
        }
        Ok(())
    }
}

struct Traversal {
    pid: i32,
    limit: usize,
    depth: usize,
    truncated: bool,
}

impl Traversal {
    fn visit(
        &mut self,
        operation: &Operation<'_>,
        element: IUIAutomationElement,
        parent: Option<usize>,
        depth: usize,
        elements: &mut Vec<DriverElement>,
        stored: &mut Vec<IUIAutomationElement>,
    ) -> Result<(), DriverFailure> {
        operation.check()?;
        // SAFETY: Inspect only properties requested in cached_tree. Pattern retrieval checks
        // availability from the cache without invoking the provider action.
        unsafe {
            if element.CachedProcessId().ok() != Some(self.pid) {
                return Ok(());
            }
            let Ok(password) = element.CachedIsPassword() else {
                return Ok(());
            };
            let index = elements.len();
            let protected = password.as_bool();
            if protected {
                return Ok(());
            }
            let Some(description) = describe(&element, index, parent) else {
                return Ok(());
            };
            elements.push(description);
            let children = element.GetCachedChildren().ok();
            stored.push(element);
            let Some(children) = children else {
                return Ok(());
            };
            let count = children.Length().unwrap_or(0);
            for child in 0..count {
                if depth >= self.depth || elements.len() >= self.limit {
                    self.truncated = true;
                    break;
                }
                if let Ok(child) = children.GetElement(child) {
                    self.visit(operation, child, Some(index), depth + 1, elements, stored)?;
                }
            }
        }
        Ok(())
    }
}

unsafe fn describe(
    element: &IUIAutomationElement,
    index: usize,
    parent_index: Option<usize>,
) -> Option<DriverElement> {
    // SAFETY: Descriptive text can be supplied by the provider. Check current protection
    // around the descriptor reads and never request the actual element value.
    unsafe {
        require_unprotected(element).ok()?;
        let identifier = element.CurrentAutomationId().ok().and_then(bounded);
        require_unprotected(element).ok()?;
        let label = element.CurrentName().ok().and_then(bounded);
        require_unprotected(element).ok()?;
        let has = |pattern| element.GetCachedPattern(pattern).is_ok();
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
            if has(pattern) && !actions.iter().any(|entry| entry == action) {
                actions.push(action.into());
            }
        }
        let settable_attributes = if has(UIA_ValuePatternId) {
            vec!["AXValue".into()]
        } else {
            Vec::new()
        };
        let frame = element
            .CachedBoundingRectangle()
            .ok()
            .map(|rect| DriverRect {
                x: f64::from(rect.left),
                y: f64::from(rect.top),
                width: (f64::from(rect.right) - f64::from(rect.left)).max(0.0),
                height: (f64::from(rect.bottom) - f64::from(rect.top)).max(0.0),
            });
        Some(DriverElement {
            index,
            parent_index,
            role: role(element.CachedControlType().unwrap_or_default()).into(),
            subrole: None,
            identifier,
            label,
            value: None,
            value_truncated: false,
            enabled: element.CachedIsEnabled().ok().map(|value| value.as_bool()),
            focused: element
                .CachedHasKeyboardFocus()
                .ok()
                .map(|value| value.as_bool()),
            frame,
            actions,
            settable_attributes,
        })
    }
}

fn bounded(text: BSTR) -> Option<String> {
    let text: String = text.to_string().chars().take(512).collect();
    (!text.is_empty()).then_some(text)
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
