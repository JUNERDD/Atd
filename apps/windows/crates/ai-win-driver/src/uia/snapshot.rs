#[path = "snapshot_element.rs"]
mod snapshot_element;

use self::snapshot_element::{Ancestry, describe, incomplete};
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
        let mut observed = Vec::new();
        let pid = operation.target.wire.pid as i32;
        let (degraded, truncated) = {
            let mut traversal = Traversal {
                ancestry: Ancestry::new(self, root.clone(), pid).map_err(|_| unavailable())?,
                pid,
                degraded: false,
                limit: element_limit.clamp(1, 1200) as usize,
                depth: depth_limit.clamp(0, 32) as usize,
                truncated: false,
            };
            traversal.visit(operation, root, None, 0, &mut elements, &mut observed)?;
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

struct Traversal<'a> {
    ancestry: Ancestry<'a>,
    pid: i32,
    limit: usize,
    depth: usize,
    truncated: bool,
    degraded: bool,
}

impl Traversal<'_> {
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
        let index = elements.len();
        match self.read_element(&element, index, parent) {
            Ok(None) => return Ok(()),
            Ok(Some(description)) => {
                elements.push(description);
                stored.push(element.clone());
            }
            Err(_) => {
                // The failed branch might include result evidence or protected content. Do not
                // publish it, and mark this observation insufficient to prove a postcondition.
                self.degraded = true;
                return Ok(());
            }
        }
        match cached_children(&element) {
            Ok(Some(children)) => {
                // SAFETY: This apartment owns the cache and its child array interface.
                match unsafe { children.Length() } {
                    Ok(count) if count >= 0 => {
                        for child in 0..count {
                            if depth >= self.depth || elements.len() >= self.limit {
                                self.truncated = true;
                                break;
                            }
                            // SAFETY: The index is bounded by the returned cache length.
                            match unsafe { children.GetElement(child) } {
                                Ok(child) => self.visit(
                                    operation,
                                    child,
                                    Some(index),
                                    depth + 1,
                                    elements,
                                    stored,
                                )?,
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

    fn read_element(
        &self,
        element: &IUIAutomationElement,
        index: usize,
        parent: Option<usize>,
    ) -> windows::core::Result<Option<DriverElement>> {
        // SAFETY: Inspect only structural properties explicitly requested in cached_tree.
        let pid = unsafe { element.CachedProcessId()? };
        if pid <= 0 {
            return Err(incomplete());
        }
        // SAFETY: The cached flag only needs reading for an element in the selected process.
        if pid != self.pid || unsafe { element.CachedIsPassword()? }.as_bool() {
            return Ok(None);
        }
        describe(&self.ancestry, element, index, parent)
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
