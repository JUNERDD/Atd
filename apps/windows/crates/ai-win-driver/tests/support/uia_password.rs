use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use windows::{
    Win32::{
        Foundation::{E_NOTIMPL, HWND, LPARAM, LRESULT, WPARAM},
        System::Variant::VARIANT,
        UI::{Accessibility::*, WindowsAndMessaging::*},
    },
    core::{IUnknown, Result, implement},
};

static INSTALL_NEXT: AtomicBool = AtomicBool::new(false);
static PASSWORD_QUERIES: AtomicUsize = AtomicUsize::new(0);

pub(super) fn password_queries() -> usize {
    PASSWORD_QUERIES.load(Ordering::Acquire)
}

pub(super) fn arm() {
    assert!(!INSTALL_NEXT.swap(true, Ordering::AcqRel));
}

pub(super) fn install_if_armed(window: HWND) {
    if !INSTALL_NEXT.swap(false, Ordering::AcqRel) {
        return;
    }
    // SAFETY: Fixture owns the standard Edit; no native protection style is modified.
    unsafe {
        assert_eq!(
            GetWindowLongPtrW(window, GWL_STYLE) & ES_PASSWORD as isize,
            0
        );
        let original = GetWindowLongPtrW(window, GWLP_WNDPROC);
        assert_ne!(original, 0);
        SetWindowLongPtrW(window, GWLP_USERDATA, original);
        assert_ne!(
            SetWindowLongPtrW(window, GWLP_WNDPROC, procedure as *const () as isize),
            0
        );
    }
}

unsafe extern "system" fn procedure(window: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: Return a UIA provider only for this test's own native field. Forward all
    // other messages to its original Win32 Edit procedure.
    unsafe {
        if msg == WM_GETOBJECT && l.0 as i32 == UiaRootObjectId {
            let provider: IRawElementProviderSimple = PasswordProvider(window.0.addr()).into();
            return UiaReturnRawElementProvider(window, w, l, &provider);
        }
        let original: WNDPROC = std::mem::transmute(GetWindowLongPtrW(window, GWLP_USERDATA));
        CallWindowProcW(original, window, msg, w, l)
    }
}

#[implement(IRawElementProviderSimple)]
struct PasswordProvider(usize);

impl IRawElementProviderSimple_Impl for PasswordProvider_Impl {
    fn ProviderOptions(&self) -> Result<ProviderOptions> {
        Ok(ProviderOptions_ServerSideProvider)
    }

    fn GetPatternProvider(&self, _: UIA_PATTERN_ID) -> Result<IUnknown> {
        Err(E_NOTIMPL.into())
    }

    fn GetPropertyValue(&self, id: UIA_PROPERTY_ID) -> Result<VARIANT> {
        Ok(if id == UIA_IsPasswordPropertyId {
            PASSWORD_QUERIES.fetch_add(1, Ordering::AcqRel);
            VARIANT::from(true)
        } else if id == UIA_ControlTypePropertyId {
            VARIANT::from(UIA_EditControlTypeId.0)
        } else {
            VARIANT::default()
        })
    }

    fn HostRawElementProvider(&self) -> Result<IRawElementProviderSimple> {
        // SAFETY: The provider belongs to this test's own edit control.
        unsafe { UiaHostProviderFromHwnd(HWND(std::ptr::without_provenance_mut(self.0))) }
    }
}
