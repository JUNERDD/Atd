use super::{Bounds, CHANGED, Target, UNSUPPORTED, hwnd};
use std::time::{Duration, Instant};
use windows::Win32::{
    Foundation::E_POINTER,
    System::{
        Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        Variant::{VT_BOOL, VariantClear},
    },
    UI::Accessibility::{
        CUIAutomation8, IUIAutomation2, IUIAutomationElement, IUIAutomationTreeWalker,
        UIA_IsControlElementPropertyId, UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId,
        UIA_PROPERTY_ID,
    },
    UI::WindowsAndMessaging::{GA_ROOT, GetAncestor},
};

const MAX_DEPTH: usize = 24;
const MAX_NODES: usize = 160;
const BUDGET: Duration = Duration::from_secs(2);

pub(super) struct Root {
    automation: IUIAutomation2,
    walker: IUIAutomationTreeWalker,
    window: IUIAutomationElement,
    focus: IUIAutomationElement,
    pid: u32,
    hwnd: usize,
}

impl Root {
    pub(super) fn bind(target: Target, active: &impl Fn() -> bool) -> Result<Self, String> {
        check(active)?;
        // SAFETY: Called on the WinRT-initialized MTA. Remote UIA transactions are bounded.
        let (automation, walker, window, focus) = unsafe {
            let automation: IUIAutomation2 =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
                    .map_err(|_| UNSUPPORTED)?;
            automation
                .SetConnectionTimeout(200)
                .map_err(|_| UNSUPPORTED)?;
            automation
                .SetTransactionTimeout(400)
                .map_err(|_| UNSUPPORTED)?;
            check(active)?;
            let walker = automation.RawViewWalker().map_err(|_| UNSUPPORTED)?;
            let window = automation
                .ElementFromHandle(hwnd(target.hwnd))
                .map_err(|_| UNSUPPORTED)?;
            if window
                .CurrentNativeWindowHandle()
                .map_err(|_| UNSUPPORTED)?
                != hwnd(target.hwnd)
            {
                return Err(CHANGED.into());
            }
            let focus = automation.GetFocusedElement().map_err(|_| UNSUPPORTED)?;
            (automation, walker, window, focus)
        };
        let root = Self {
            automation,
            walker,
            window,
            focus,
            pid: target.identity.pid(),
            hwnd: target.hwnd,
        };
        if !root.current(active) {
            return Err(CHANGED.into());
        }
        Ok(root)
    }

    pub(super) fn current(&self, active: &impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + BUDGET;
        let bounded = || active() && Instant::now() < deadline;
        self.focus_is_safe(&bounded).is_ok()
    }

    fn focus_is_safe(&self, active: &impl Fn() -> bool) -> Result<(), String> {
        check(active)?;
        // SAFETY: Queries only the identity of the focused UIA provider on the same MTA.
        let focused = unsafe { self.automation.GetFocusedElement() }.map_err(|_| UNSUPPORTED)?;
        if !self.same(&focused, &self.focus)? {
            return Err(CHANGED.into());
        }
        let mut node = focused;
        for _ in 0..MAX_DEPTH {
            check(active)?;
            if !self.identify(&node)? || !unprotected(password(&node)?)? {
                return Err(UNSUPPORTED.into());
            }
            check(active)?;
            if self.same(&node, &self.window)? {
                return check(active);
            }
            // SAFETY: Read a provider's parent. Each ancestor is validated before use.
            node = unsafe { self.walker.GetParentElement(&node) }.map_err(|_| UNSUPPORTED)?;
        }
        Err(UNSUPPORTED.into())
    }

    pub(super) fn regions(
        &self,
        target: Target,
        active: &impl Fn() -> bool,
    ) -> Result<Vec<Bounds>, String> {
        let until = Instant::now() + BUDGET;
        let bounded = || active() && Instant::now() < until;
        self.focus_is_safe(&bounded)?;
        // SAFETY: The exact root and focused ancestry are authorized, with no password
        // provider. The property reports the root's bounds in physical desktop coordinates.
        let rectangle =
            unsafe { self.window.CurrentBoundingRectangle() }.map_err(|_| UNSUPPORTED)?;
        if !target.geometry.owns_uia_root(rectangle) {
            return Err(UNSUPPORTED.into());
        }
        let frame = target.geometry.frame_bounds().ok_or(UNSUPPORTED)?;
        let mut pending = Vec::new();
        if let Some(first) = self.first(&self.window)? {
            pending.push((first, 0, frame));
        }
        let mut visited = 0;
        let mut regions = Vec::new();
        while let Some((node, depth, parent)) = pending.pop() {
            check(&bounded)?;
            if visited >= MAX_NODES {
                return Err(UNSUPPORTED.into());
            }
            visited += 1;
            if let Some(sibling) = self.next(&node)? {
                pending.push((sibling, depth, parent));
            }
            check(&bounded)?;
            if !self.identify(&node)? {
                continue;
            }
            if !unprotected(password(&node)?)? {
                continue;
            }
            check(&bounded)?;
            if bool_property(&node, UIA_IsOffscreenPropertyId)? != Some(false) {
                continue;
            }
            check(&bounded)?;
            // SAFETY: Every raw ancestor through the window, as well as this node, is
            // known visible and non-password. This reads only physical screen coordinates.
            let rect = unsafe { node.CurrentBoundingRectangle() }.map_err(|_| UNSUPPORTED)?;
            let Some(bounds) = target
                .geometry
                .bounds(rect)
                .filter(|bounds| within(*bounds, parent))
            else {
                continue;
            };
            check(&bounded)?;
            if bool_property(&node, UIA_IsControlElementPropertyId)? == Some(true)
                && !regions.contains(&bounds)
            {
                regions.push(bounds);
            }
            check(&bounded)?;
            if let Some(child) = self.first(&node)? {
                if depth >= MAX_DEPTH {
                    return Err(UNSUPPORTED.into());
                }
                pending.push((child, depth + 1, bounds));
            }
        }
        self.focus_is_safe(&bounded)?;
        if regions.is_empty() {
            Err(UNSUPPORTED.into())
        } else {
            Ok(regions)
        }
    }

    fn identify(&self, element: &IUIAutomationElement) -> Result<bool, String> {
        // SAFETY: These are provider identity properties. A virtual element may have
        // no HWND; its exact raw ancestry still has to terminate at the verified window.
        unsafe {
            let pid = element.CurrentProcessId().map_err(|_| UNSUPPORTED)?;
            if pid as u32 != self.pid {
                return Ok(false);
            }
            let native = element
                .CurrentNativeWindowHandle()
                .map_err(|_| UNSUPPORTED)?;
            Ok(native.is_invalid() || GetAncestor(native, GA_ROOT) == hwnd(self.hwnd))
        }
    }

    fn same(&self, a: &IUIAutomationElement, b: &IUIAutomationElement) -> Result<bool, String> {
        // SAFETY: Both references and their automation client are used on the owning MTA.
        unsafe { self.automation.CompareElements(a, b) }
            .map(|same| same.as_bool())
            .map_err(|_| UNSUPPORTED.into())
    }

    fn first(&self, node: &IUIAutomationElement) -> Result<Option<IUIAutomationElement>, String> {
        // SAFETY: Read the first child; the caller separately validates any returned element.
        optional(unsafe { self.walker.GetFirstChildElement(node) })
    }

    fn next(&self, node: &IUIAutomationElement) -> Result<Option<IUIAutomationElement>, String> {
        // SAFETY: Walk only the already scoped root's control subtree.
        optional(unsafe { self.walker.GetNextSiblingElement(node) })
    }
}

fn check(active: &impl Fn() -> bool) -> Result<(), String> {
    active().then_some(()).ok_or_else(|| CHANGED.into())
}

fn optional(
    result: windows::core::Result<IUIAutomationElement>,
) -> Result<Option<IUIAutomationElement>, String> {
    match result {
        Ok(element) => Ok(Some(element)),
        Err(error) if error.code() == E_POINTER => Ok(None),
        Err(_) => Err(UNSUPPORTED.into()),
    }
}

fn within(bounds: Bounds, scope: Bounds) -> bool {
    bounds.left >= scope.left
        && bounds.top >= scope.top
        && bounds.right <= scope.right
        && bounds.bottom <= scope.bottom
}

fn unprotected(password: Option<bool>) -> Result<bool, &'static str> {
    match password {
        Some(false) => Ok(true),
        Some(true) => Err(UNSUPPORTED),
        None => Ok(false),
    }
}

fn password(element: &IUIAutomationElement) -> Result<Option<bool>, String> {
    bool_property(element, UIA_IsPasswordPropertyId)
}

fn bool_property(
    element: &IUIAutomationElement,
    property: UIA_PROPERTY_ID,
) -> Result<Option<bool>, String> {
    // SAFETY: Explicit boolean metadata only. Read the union arm only for VT_BOOL and clear
    // the provider's initialized VARIANT regardless of its type.
    unsafe {
        let mut value = element
            .GetCurrentPropertyValueEx(property, true)
            .map_err(|_| UNSUPPORTED)?;
        let inner = &*value.Anonymous.Anonymous;
        let value_if_explicit = if inner.vt == VT_BOOL {
            match inner.Anonymous.boolVal.0 {
                0 => Some(false),
                -1 => Some(true),
                _ => None,
            }
        } else {
            None
        };
        let _ = VariantClear(&mut value);
        Ok(value_if_explicit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_protection_aborts_and_unknown_ancestry_contributes_no_bounds() {
        assert_eq!(unprotected(Some(false)), Ok(true));
        assert_eq!(unprotected(None), Ok(false));
        assert_eq!(unprotected(Some(true)), Err(UNSUPPORTED));
    }

    #[test]
    fn a_control_box_cannot_extend_outside_its_verified_parent() {
        let parent = Bounds {
            left: 10,
            top: 20,
            right: 80,
            bottom: 100,
        };
        assert!(within(
            Bounds {
                left: 11,
                top: 21,
                right: 79,
                bottom: 99
            },
            parent
        ));
        assert!(!within(Bounds { left: 9, ..parent }, parent));
        assert!(!within(
            Bounds {
                bottom: 101,
                ..parent
            },
            parent
        ));
    }
}
