#[path = "snapshot_element.rs"]
mod snapshot_element;

use self::snapshot_element::{Descriptors, describe, incomplete};
use super::{Uia, protection::visible_password, unavailable};
use crate::guard::Operation;
use ai_win_driver_kit::{
    DriverElement, DriverFailure, DriverRefusalCode as Code, DriverSnapshotResult,
};
use windows::{
    Win32::{
        Foundation::{HWND, S_OK},
        System::Variant::VARIANT,
        UI::Accessibility::*,
    },
    core::{HRESULT, Interface},
};

const PROPERTIES: &[UIA_PROPERTY_ID] = &[
    UIA_ProcessIdPropertyId,
    UIA_ControlTypePropertyId,
    UIA_BoundingRectanglePropertyId,
    UIA_IsEnabledPropertyId,
    UIA_IsOffscreenPropertyId,
    UIA_HasKeyboardFocusPropertyId,
    UIA_IsPasswordPropertyId,
    UIA_NativeWindowHandlePropertyId,
    UIA_IsControlElementPropertyId,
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
    UIA_TextEditPatternId,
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
        let mut observed = Vec::new();
        let limit = element_limit.clamp(1, 1200) as usize;
        let (degraded, truncated) = {
            let mut traversal = Traversal {
                descriptors: Descriptors::new(
                    self,
                    operation.target.hwnd,
                    operation.target.wire.pid,
                )
                .map_err(|_| unavailable())?,
                remaining: (limit * 8).clamp(1200, 9_600),
                degraded: false,
                limit,
                depth: depth_limit.clamp(0, 32) as usize,
                truncated: false,
            };
            traversal.visit(
                operation,
                root,
                Branch::default(),
                &mut elements,
                &mut observed,
            )?;
            (traversal.degraded, traversal.truncated)
        };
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
        self.snapshot = observed;
        Ok(DriverSnapshotResult {
            snapshot_id: self.snapshot_id.clone(),
            target: operation.target.wire,
            window_title: elements.first().and_then(|element| element.label.clone()),
            elements,
            truncated,
            degraded_reason: degraded.then(|| "uiaIncomplete".into()),
        })
    }

    fn cached_tree(&self, hwnd: HWND) -> windows::core::Result<IUIAutomationElement> {
        // SAFETY: All handles and COM interfaces are used in the worker's apartment. The cache
        // requests only structural descriptors, protection flags and pattern handles.
        unsafe {
            let cache = self.automation.CreateCacheRequest()?;
            cache.SetTreeScope(TreeScope_Subtree)?;
            cache.SetTreeFilter(&self.automation.RawViewCondition()?)?;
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
    descriptors: Descriptors,
    remaining: usize,
    limit: usize,
    depth: usize,
    truncated: bool,
    degraded: bool,
}

#[derive(Clone, Copy, Default)]
struct Branch {
    parent: Option<usize>,
    editable: bool,
    raw_depth: usize,
    view_depth: usize,
}

impl Traversal {
    fn visit(
        &mut self,
        operation: &Operation<'_>,
        element: IUIAutomationElement,
        mut branch: Branch,
        elements: &mut Vec<DriverElement>,
        stored: &mut Vec<IUIAutomationElement>,
    ) -> Result<(), DriverFailure> {
        if self.remaining == 0 || branch.raw_depth > 64 {
            self.truncated = true;
            return Ok(());
        }
        self.remaining -= 1;
        operation.check_lifetime()?;
        match self.read_branch(&element, &mut branch, elements, stored) {
            Ok(true) => {}
            Ok(false) => return Ok(()),
            Err(_) => {
                self.degraded = true;
                return Ok(());
            }
        }
        if branch.raw_depth == 0 || self.remaining.is_multiple_of(32) {
            operation.check()?;
        }
        branch.raw_depth += 1;
        match cached_children(&element) {
            Ok(Some(children)) => {
                // SAFETY: This apartment owns the cache and its child array interface.
                match unsafe { children.Length() } {
                    Ok(count) if count >= 0 => {
                        for child in 0..count {
                            if self.remaining == 0
                                || branch.view_depth > self.depth
                                || elements.len() >= self.limit
                            {
                                self.truncated = true;
                                break;
                            }
                            // SAFETY: The index is bounded by the returned cache length.
                            match unsafe { children.GetElement(child) } {
                                Ok(child) => {
                                    self.visit(operation, child, branch, elements, stored)?
                                }
                                Err(_) => self.degraded = true,
                            }
                        }
                    }
                    _ => self.degraded = true,
                }
            }
            Ok(None) => {}
            Err(_) => self.degraded = true,
        }
        Ok(())
    }

    fn read_branch(
        &self,
        element: &IUIAutomationElement,
        branch: &mut Branch,
        elements: &mut Vec<DriverElement>,
        stored: &mut Vec<IUIAutomationElement>,
    ) -> windows::core::Result<bool> {
        if !self.descriptors.in_unprotected_scope(element)? {
            return Ok(false);
        }
        branch.editable |= Descriptors::editable(element)?;
        // SAFETY: The raw cache includes the control-view projection flag. Keep all ancestors
        // for protection, but suppress non-control wrappers from the published observation.
        if branch.raw_depth == 0 || unsafe { element.CachedIsControlElement()? }.as_bool() {
            let index = elements.len();
            let Some(description) = describe(
                &self.descriptors,
                element,
                index,
                branch.parent,
                branch.editable,
            )?
            else {
                return Ok(false);
            };
            elements.push(description);
            stored.push(element.clone());
            branch.parent = Some(index);
            branch.view_depth += 1;
        }
        Ok(true)
    }
}

fn cached_children(
    element: &IUIAutomationElement,
) -> windows::core::Result<Option<IUIAutomationElementArray>> {
    // SAFETY: GetCachedChildren can legally return S_OK and a null array for a cached leaf.
    // Check the actual HRESULT before adopting the single COM reference from a non-null output.
    unsafe {
        let mut children = std::ptr::null_mut();
        let status = (element.vtable().GetCachedChildren)(element.as_raw(), &mut children);
        if children_available(status, children)? {
            Ok(Some(IUIAutomationElementArray::from_raw(children)))
        } else {
            Ok(None)
        }
    }
}

fn children_available(
    status: HRESULT,
    children: *mut std::ffi::c_void,
) -> windows::core::Result<bool> {
    status.ok()?;
    if status != S_OK {
        return Err(incomplete());
    }
    Ok(!children.is_null())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::{E_FAIL, E_POINTER, S_FALSE};

    #[test]
    fn successful_cached_leaf_is_distinct_from_failed_children_lookup() {
        let null = std::ptr::null_mut();
        assert!(!children_available(S_OK, null).unwrap());
        assert!(children_available(S_FALSE, null).is_err());
        assert_eq!(children_available(E_FAIL, null).unwrap_err().code(), E_FAIL);
        assert_eq!(
            children_available(E_POINTER, null).unwrap_err().code(),
            E_POINTER
        );
    }
}
