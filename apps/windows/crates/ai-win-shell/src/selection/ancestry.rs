#[cfg_attr(not(windows), allow(dead_code))]
mod model;
#[cfg(all(windows, test))]
mod native_fixture;

use super::Failure;
#[cfg(windows)]
pub(super) use model::TextKind;
#[cfg(windows)]
use {
    super::{uia_reader::explicit_false, worker::Request},
    model::trace,
    windows::Win32::{
        Foundation::HWND,
        UI::{
            Accessibility::{
                IUIAutomation2, IUIAutomationElement, IUIAutomationTreeWalker,
                UIA_EditControlTypeId, UIA_IsPasswordPropertyId,
            },
            WindowsAndMessaging::{
                ES_PASSWORD, GA_ROOT, GetAncestor, GetClassNameW, GetWindowThreadProcessId,
                RealGetWindowClassW,
            },
        },
    },
};

#[cfg(windows)]
pub(super) struct Ancestry<'a> {
    ui: &'a IUIAutomation2,
    request: &'a Request,
    walker: IUIAutomationTreeWalker,
    root: IUIAutomationElement,
    pub(super) focus: IUIAutomationElement,
    window: HWND,
    pid: u32,
}

#[cfg(windows)]
impl<'a> Ancestry<'a> {
    pub(super) fn bind(ui: &'a IUIAutomation2, request: &'a Request) -> Result<Self, Failure> {
        request.live()?;
        let window = HWND(request.target.identity.window_handle() as *mut _);
        request.live()?;
        // SAFETY: UIA belongs to this MTA. ElementFromHandle binds the real HWND validated by
        // Request::live, rather than treating a provider's highest reported parent as the root.
        let root = unsafe { ui.ElementFromHandle(window) }.map_err(|_| Failure::Protected)?;
        // SAFETY: The actual HWND-backed root remains on the same MTA.
        let root_hwnd =
            unsafe { root.CurrentNativeWindowHandle() }.map_err(|_| Failure::Protected)?;
        if root_hwnd != window {
            return Err(Failure::TargetChanged);
        }
        request.live()?;
        // SAFETY: Raw view preserves intermediate containers that control/content views omit.
        let walker = unsafe { ui.RawViewWalker() }.map_err(|_| Failure::Protected)?;
        let focus = current_focus(ui, request)?;
        let proof = Self {
            ui,
            request,
            walker,
            root,
            focus,
            window,
            pid: request.target.identity.process,
        };
        proof.chain(&proof.focus)?;
        proof.fresh()?;
        Ok(proof)
    }

    pub(super) fn compare(
        &self,
        a: &IUIAutomationElement,
        b: &IUIAutomationElement,
    ) -> Result<bool, Failure> {
        self.request.live()?;
        // SAFETY: CompareElements inspects identity on the same MTA without reading content.
        unsafe { self.ui.CompareElements(a, b) }
            .map(|same| same.as_bool())
            .map_err(|_| Failure::Protected)
    }

    pub(super) fn require_current(&self, focus: &IUIAutomationElement) -> Result<(), Failure> {
        if !self.compare(focus, &self.focus)? {
            return Err(Failure::TargetChanged);
        }
        self.fresh()
    }

    pub(super) fn containing(
        &self,
        element: &IUIAutomationElement,
        container: &IUIAutomationElement,
    ) -> Result<(), Failure> {
        let chain = self.chain(element)?;
        for node in &chain {
            if self.compare(node, container)? {
                return self.fresh();
            }
        }
        Err(Failure::Protected)
    }

    fn chain(&self, node: &IUIAutomationElement) -> Result<Vec<IUIAutomationElement>, Failure> {
        trace(
            node.clone(),
            &self.root,
            |a, b| self.compare(a, b),
            |node| self.inspect(node),
            |node| {
                self.fresh()?;
                // SAFETY: Only this MTA's raw UIA walker touches the checked external element.
                let parent = unsafe { self.walker.GetParentElement(node) }
                    .map_err(|_| Failure::Protected)?;
                Ok(parent)
            },
        )
    }

    fn inspect(&self, element: &IUIAutomationElement) -> Result<(), Failure> {
        self.fresh()?;
        // SAFETY: These are identity and protection queries only. The VARIANT result is
        // consumed and released by explicit_false, including unknown provider types.
        unsafe {
            if element.CurrentProcessId().ok() != Some(self.pid as i32) {
                return Err(Failure::Protected);
            }
            let native = element
                .CurrentNativeWindowHandle()
                .map_err(|_| Failure::Protected)?;
            if !native.is_invalid() {
                let mut pid = 0;
                if GetAncestor(native, GA_ROOT) != self.window
                    || GetWindowThreadProcessId(native, Some(&mut pid)) == 0
                    || pid != self.pid
                {
                    return Err(Failure::TargetChanged);
                }
            }
            self.request.live()?;
            let password = element
                .GetCurrentPropertyValueEx(UIA_IsPasswordPropertyId, true)
                .map_err(|_| Failure::Protected)?;
            if !explicit_false(password) {
                return Err(Failure::Protected);
            }
        }
        self.fresh()
    }

    pub(super) fn fresh(&self) -> Result<(), Failure> {
        let observed = current_focus(self.ui, self.request)?;
        if !self.compare(&self.focus, &observed)? {
            return Err(Failure::TargetChanged);
        }
        self.request.live()
    }

    pub(super) fn text_kind(&self) -> Result<TextKind, Failure> {
        self.fresh()?;
        // SAFETY: Read metadata only for the already rooted, non-password focused element.
        let control = unsafe { self.focus.CurrentControlType() }.map_err(|_| Failure::Protected)?;
        self.request.live()?;
        // SAFETY: This handle is only used for Win32 class queries. Its ancestry was checked.
        let native =
            unsafe { self.focus.CurrentNativeWindowHandle() }.map_err(|_| Failure::Protected)?;
        let qualified = classify_edit(native, control == UIA_EditControlTypeId);
        self.fresh()?;
        Ok(qualified)
    }
}

#[cfg(windows)]
fn current_focus(ui: &IUIAutomation2, request: &Request) -> Result<IUIAutomationElement, Failure> {
    request.live()?;
    // SAFETY: This only obtains the UIA element and its focus metadata on the dedicated MTA.
    let focus = unsafe { ui.GetFocusedElement() }.map_err(|_| Failure::TargetChanged)?;
    request.live()?;
    // SAFETY: No application values are queried when checking the exact element's focus.
    if !unsafe { focus.CurrentHasKeyboardFocus() }.is_ok_and(|value| value.as_bool()) {
        return Err(Failure::TargetChanged);
    }
    Ok(focus)
}

#[cfg(windows)]
fn classify_edit(native: HWND, edit_type: bool) -> TextKind {
    if native.is_invalid() {
        return model::classify_edit(edit_type, None);
    }
    let mut name = [0u16; 16];
    let mut real = [0u16; 16];
    let expected = [
        u16::from(b'E'),
        u16::from(b'd'),
        u16::from(b'i'),
        u16::from(b't'),
    ];
    // SAFETY: ONLY queries identity/style metadata from the active, already verified HWND.
    let plain = unsafe {
        GetClassNameW(native, &mut name) == 4
            && RealGetWindowClassW(native, &mut real) == 4
            && name[..4] == expected
            && real[..4] == expected
            && super::target::window_style(native).is_ok_and(|style| style & ES_PASSWORD == 0)
    };
    model::classify_edit(edit_type, Some(plain))
}
