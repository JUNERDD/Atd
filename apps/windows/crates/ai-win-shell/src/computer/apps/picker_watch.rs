use std::{cell::RefCell, rc::Rc};
use windows::{
    Win32::{
        Foundation::*,
        UI::{Shell::IFileOpenDialog, WindowsAndMessaging::*},
    },
    core::{Error, Result},
};

type Active = (IFileOpenDialog, Rc<dyn Fn() -> bool>);
thread_local! {
    static ACTIVE: RefCell<Option<Active>> = const { RefCell::new(None) };
}

pub(super) struct Watch(usize);
impl Watch {
    pub fn new(dialog: &IFileOpenDialog, stop: Rc<dyn Fn() -> bool>) -> Result<Self> {
        // SAFETY: the picker enters a modal message pump on its private STA thread.
        let id = unsafe { SetTimer(None, 0, 100, Some(check)) };
        if id == 0 {
            return Err(Error::from_thread());
        }
        ACTIVE.with(|active| active.replace(Some((dialog.clone(), stop))));
        Ok(Self(id))
    }
}
unsafe extern "system" fn check(_: HWND, _: u32, _: usize, _: u32) {
    ACTIVE.with(|active| {
        if let Some((dialog, stop)) = &*active.borrow()
            && stop()
        {
            // SAFETY: same STA and same IFileOpenDialog which installed this timer.
            unsafe {
                let _ = dialog.Close(ERROR_CANCELLED.to_hresult());
            }
        }
    })
}
impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: timer is thread-local and dropped on its owner STA before COM teardown.
        unsafe {
            let _ = KillTimer(None, self.0);
        }
        ACTIVE.with(RefCell::take);
    }
}
