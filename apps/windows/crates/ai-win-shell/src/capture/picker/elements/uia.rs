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
        UIA_IsPasswordPropertyId,
    },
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
            let walker = automation.ControlViewWalker().map_err(|_| UNSUPPORTED)?;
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
            if !self.identify(&node)? || !safe_input(&node)? {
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
        let mut pending = Vec::new();
        if let Some(first) = self.first(&self.window)? {
            pending.push((first, 0));
        }
        let mut visited = 0;
        let mut regions = Vec::new();
        while let Some((node, depth)) = pending.pop() {
            check(&bounded)?;
            if visited >= MAX_NODES {
                break;
            }
            visited += 1;
            if let Some(sibling) = self.next(&node)? {
                pending.push((sibling, depth));
            }
            check(&bounded)?;
            if !self.identify(&node)? || !safe_input(&node).unwrap_or(false) {
                continue;
            }
            // SAFETY: Read only structural visibility and screen coordinates for a verified
            // same-process, explicitly non-password element. No UIA names, values, or text.
            let is_visible = !unsafe { node.CurrentIsOffscreen() }
                .map_err(|_| UNSUPPORTED)?
                .as_bool();
            if is_visible {
                check(&bounded)?;
                // SAFETY: Visibility/protection were checked above and the target stays live.
                let rect = unsafe { node.CurrentBoundingRectangle() }.map_err(|_| UNSUPPORTED)?;
                if let Some(bounds) = target.geometry.bounds(rect)
                    && !regions.contains(&bounds)
                {
                    regions.push(bounds);
                }
                if depth < MAX_DEPTH
                    && let Some(child) = self.first(&node)?
                {
                    pending.push((child, depth + 1));
                }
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
        // SAFETY: This reads the provider process ID only.
        unsafe { element.CurrentProcessId() }
            .map(|pid| pid as u32 == self.pid)
            .map_err(|_| UNSUPPORTED.into())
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

fn safe_input(element: &IUIAutomationElement) -> Result<bool, String> {
    // SAFETY: Explicit boolean metadata only. Read the union arm only for VT_BOOL and clear
    // the provider's initialized VARIANT regardless of its type.
    unsafe {
        let mut value = element
            .GetCurrentPropertyValueEx(UIA_IsPasswordPropertyId, true)
            .map_err(|_| UNSUPPORTED)?;
        let inner = &*value.Anonymous.Anonymous;
        let allowed = inner.vt == VT_BOOL && inner.Anonymous.boolVal.0 == 0;
        let _ = VariantClear(&mut value);
        Ok(allowed)
    }
}
