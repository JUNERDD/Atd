use super::*;
use crate::capabilities::surfaces::selection::uia_reader::Mta;
use windows::{
    Win32::{
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        UI::{
            Accessibility::CUIAutomation8,
            WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, WINDOW_EX_STYLE, WS_CHILD, WS_POPUP,
            },
        },
    },
    core::w,
};

struct Window(HWND);

impl Window {
    fn edit(owner: Option<HWND>, password: bool) -> Self {
        let style = owner.map_or(WS_POPUP, |_| WS_CHILD);
        let style = if password {
            style | windows::Win32::UI::WindowsAndMessaging::WINDOW_STYLE(ES_PASSWORD as u32)
        } else {
            style
        };
        // SAFETY: This is a private built-in Win32 Edit fixture with synthetic, empty content.
        Self(
            unsafe {
                CreateWindowExW(
                    WINDOW_EX_STYLE::default(),
                    w!("Edit"),
                    w!(""),
                    style,
                    0,
                    0,
                    80,
                    24,
                    owner,
                    None,
                    None,
                    None,
                )
            }
            .unwrap(),
        )
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: The fixture creates and destroys its own native window on this one thread.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

#[test]
#[ignore = "requires native Windows UIA and a desktop window station"]
fn native_edit_fixture_does_not_admit_a_password_parent() {
    let _mta = Mta::enter().unwrap();
    let root = Window::edit(None, true);
    let child = Window::edit(Some(root.0), false);
    // SAFETY: The fixture creates an in-process system automation client on its own MTA.
    let automation: IUIAutomation2 =
        unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }.unwrap();
    // SAFETY: Both HWNDs belong to this synthetic fixture, and UIA returns owned elements.
    let (parent, leaf, walker) = unsafe {
        (
            automation.ElementFromHandle(root.0).unwrap(),
            automation.ElementFromHandle(child.0).unwrap(),
            automation.RawViewWalker().unwrap(),
        )
    };
    assert_eq!(classify_edit(child.0, true), model::TextKind::StandardEdit);
    let safe = |element: &IUIAutomationElement| {
        // SAFETY: Read only native UIA protection metadata on the initialized test MTA.
        let value = unsafe { element.GetCurrentPropertyValueEx(UIA_IsPasswordPropertyId, true) }
            .map_err(|_| Failure::Protected)?;
        explicit_false(value)
            .then_some(())
            .ok_or(Failure::Protected)
    };
    assert!(safe(&leaf).is_ok());
    assert!(safe(&parent).is_err());
    let rooted = trace(
        leaf,
        &parent,
        |a, b| {
            // SAFETY: Both live fixture elements belong to the same system automation client.
            unsafe { automation.CompareElements(a, b) }
                .map(|same| same.as_bool())
                .map_err(|_| Failure::Protected)
        },
        safe,
        |element| {
            // SAFETY: Only reads the owning raw UIA test tree; no text/value access.
            unsafe { walker.GetParentElement(element) }.map_err(|_| Failure::Protected)
        },
    );
    assert!(matches!(rooted, Err(Failure::Protected)));
}
