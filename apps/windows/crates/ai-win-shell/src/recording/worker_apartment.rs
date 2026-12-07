use super::worker::Failure;
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};

pub(super) struct Mta;
impl Mta {
    pub(super) fn open() -> Result<Self, Failure> {
        // SAFETY: The dedicated worker has not initialized COM; the guard balances initialization.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }.map_err(|_| Failure::Encoder)?;
        Ok(Self)
    }
}
impl Drop for Mta {
    fn drop(&mut self) {
        // SAFETY: The worker owns the matching successful initialization.
        unsafe { CoUninitialize() };
    }
}
