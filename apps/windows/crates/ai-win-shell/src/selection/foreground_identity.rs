use super::target::{Identity, Target, desktop_ready};

/// A query-only identity. This value grants neither permission to read text nor authority to move
/// focus or synthesize input. Source providers must separately verify their exact UIA element.
#[derive(Clone, Copy, Debug)]
pub(in crate::capabilities::surfaces) struct ForegroundIdentity(Identity);

impl ForegroundIdentity {
    pub(in crate::capabilities::surfaces) fn is_foreground(self) -> bool {
        desktop_ready() && self.0.is_foreground()
    }

    pub(in crate::capabilities::surfaces) fn pid(self) -> u32 {
        self.0.process
    }

    pub(in crate::capabilities::surfaces) fn app_name(self) -> Option<String> {
        self.0.app_name()
    }
}

pub(in crate::capabilities::surfaces) fn capture_foreground(
    expected: usize,
) -> Option<ForegroundIdentity> {
    Target::capture(expected)
        .ok()
        .map(|target| ForegroundIdentity(target.identity))
}
