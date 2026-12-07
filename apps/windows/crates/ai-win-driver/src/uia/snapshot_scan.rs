use super::{
    snapshot_element::{Descriptors, incomplete},
    snapshot_runtime::cached_runtime_id,
    snapshot_scope::{Metadata, RuntimeId, ScopeTree},
};
use crate::{guard::Operation, uia::Uia};
use ai_win_driver_kit::DriverFailure;
use windows::{
    Win32::{
        Foundation::{HWND, S_OK},
        UI::Accessibility::*,
    },
    core::{HRESULT, Interface},
};

pub(super) const SCOPE_PROPERTIES: &[UIA_PROPERTY_ID] = &[
    UIA_RuntimeIdPropertyId,
    UIA_ProcessIdPropertyId,
    UIA_ControlTypePropertyId,
    UIA_IsOffscreenPropertyId,
    UIA_IsPasswordPropertyId,
    UIA_NativeWindowHandlePropertyId,
    UIA_IsControlElementPropertyId,
    UIA_IsValuePatternAvailablePropertyId,
    UIA_IsTextEditPatternAvailablePropertyId,
];

const DESCRIPTOR_PROPERTIES: &[UIA_PROPERTY_ID] = &[
    UIA_BoundingRectanglePropertyId,
    UIA_IsEnabledPropertyId,
    UIA_HasKeyboardFocusPropertyId,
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
];

pub(super) fn tree(
    uia: &Uia,
    hwnd: HWND,
    for_descriptors: bool,
) -> windows::core::Result<IUIAutomationElement> {
    // SAFETY: The cache belongs to the worker's apartment. Neither pass requests Name, values,
    // or any other content. Only the first pass needs structural fields for publication.
    unsafe {
        let cache = uia.automation.CreateCacheRequest()?;
        cache.SetTreeScope(TreeScope_Subtree)?;
        cache.SetTreeFilter(&uia.automation.RawViewCondition()?)?;
        for &property in SCOPE_PROPERTIES {
            cache.AddProperty(property)?;
        }
        if for_descriptors {
            for &property in DESCRIPTOR_PROPERTIES {
                cache.AddProperty(property)?;
            }
            for &pattern in PATTERNS {
                cache.AddPattern(pattern)?;
            }
        }
        uia.automation.ElementFromHandleBuildCache(hwnd, &cache)
    }
}

pub(super) struct Candidate {
    pub raw: usize,
    pub parent: Option<usize>,
    pub editable: bool,
    pub id: RuntimeId,
    pub metadata: Metadata,
    pub element: IUIAutomationElement,
}

pub(super) struct Scan<'a> {
    descriptors: &'a Descriptors,
    remaining: usize,
    limit: usize,
    depth: usize,
    collect: bool,
    projected: usize,
    pub scope: ScopeTree,
    pub candidates: Vec<Candidate>,
    pub truncated: bool,
    pub degraded: bool,
}

#[derive(Clone, Copy, Default)]
struct Branch {
    parent: Option<usize>,
    projected_parent: Option<usize>,
    editable: bool,
    raw_depth: usize,
    view_depth: usize,
}

impl<'a> Scan<'a> {
    pub(super) fn new(
        descriptors: &'a Descriptors,
        limit: usize,
        depth: usize,
        collect: bool,
    ) -> Self {
        Self {
            descriptors,
            remaining: (limit * 8).clamp(1200, 9_600),
            limit,
            depth,
            collect,
            projected: 0,
            scope: ScopeTree::default(),
            candidates: Vec::new(),
            truncated: false,
            degraded: false,
        }
    }

    pub(super) fn read(
        &mut self,
        operation: &Operation<'_>,
        root: IUIAutomationElement,
    ) -> Result<(), DriverFailure> {
        self.visit(operation, root, Branch::default())
    }

    fn visit(
        &mut self,
        operation: &Operation<'_>,
        element: IUIAutomationElement,
        mut branch: Branch,
    ) -> Result<(), DriverFailure> {
        if self.remaining == 0 || branch.raw_depth > 64 {
            self.truncated = true;
            return Ok(());
        }
        self.remaining -= 1;
        operation.check_lifetime()?;
        match self.record(&element, &mut branch) {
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
        let children = match cached_children(&element) {
            Ok(Some(children)) => children,
            Ok(None) => return Ok(()),
            Err(_) => {
                self.degraded = true;
                return Ok(());
            }
        };
        // SAFETY: This apartment owns the cache and its child array interface.
        let count = match unsafe { children.Length() } {
            Ok(count) if count >= 0 => count,
            _ => {
                self.degraded = true;
                return Ok(());
            }
        };
        for child in 0..count {
            if self.remaining == 0 || branch.view_depth > self.depth || self.projected >= self.limit
            {
                self.truncated = true;
                break;
            }
            // SAFETY: The index is bounded by the returned cache length.
            match unsafe { children.GetElement(child) } {
                Ok(child) => self.visit(operation, child, branch)?,
                Err(_) => self.degraded = true,
            }
        }
        Ok(())
    }

    fn record(
        &mut self,
        element: &IUIAutomationElement,
        branch: &mut Branch,
    ) -> windows::core::Result<bool> {
        let Some(metadata) = self.descriptors.metadata(element)? else {
            return Ok(false);
        };
        let id = cached_runtime_id(element)?;
        let raw = self
            .scope
            .record(id.clone(), branch.parent, metadata.clone());
        branch.parent = Some(raw);
        branch.editable |= metadata.editable;
        if branch.raw_depth == 0 || metadata.control {
            if self.collect {
                self.candidates.push(Candidate {
                    raw,
                    parent: branch.projected_parent,
                    editable: branch.editable,
                    id,
                    metadata,
                    element: element.clone(),
                });
            }
            branch.projected_parent = Some(self.projected);
            self.projected += 1;
            branch.view_depth += 1;
        }
        Ok(true)
    }
}

fn cached_children(
    element: &IUIAutomationElement,
) -> windows::core::Result<Option<IUIAutomationElementArray>> {
    // SAFETY: GetCachedChildren can return S_OK and a null array for a cached leaf. Check
    // the actual HRESULT before adopting the single COM reference from a non-null output.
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
