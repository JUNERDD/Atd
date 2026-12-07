use super::super::{choice, sharing::desktop::interactive};
use super::scope::Scope;
use windows::Win32::{
    Foundation::HWND,
    System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize},
};

pub(super) struct Dialog<'a> {
    pub owner: HWND,
    pub active: &'a dyn Fn() -> bool,
}

impl Dialog<'_> {
    pub fn confirm(&self, scope: &Scope) -> bool {
        let details = format!(
            "{}\n\n{}\n\nAllowed sites\n{}",
            scope.label,
            scope.start.as_str(),
            scope.origins.join("\n")
        );
        self.choose(
            "Open an isolated browser profile?",
            &details,
            "Open Browser",
        )
    }

    pub fn choose(&self, title: &str, details: &str, primary: &str) -> bool {
        let buttons = [primary.into(), "Cancel".into()];
        let stopped = || !(self.active)() || !interactive();
        !stopped()
            && choice::choose(self.owner, title, details, &buttons, &stopped) == Some(0)
            && !stopped()
    }
}

pub(super) struct Apartment;
impl Apartment {
    pub fn start() -> Option<Self> {
        // SAFETY: This is the dedicated dialog thread. Its matching uninitialize is in Drop.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().ok()?;
        }
        Some(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: This apartment is destroyed on the thread that initialized it.
        unsafe { CoUninitialize() };
    }
}
