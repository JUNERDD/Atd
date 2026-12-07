use std::marker::PhantomData;
use windows::{
    Win32::System::{
        Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize},
        WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    },
    core::Result,
};

/// RAII WinRT + COM multithreaded apartment guard bound to its initializing worker thread.
#[derive(Debug)]
pub(crate) struct WinrtMta(PhantomData<*const ()>);

impl WinrtMta {
    pub(crate) fn enter() -> Result<Self> {
        // SAFETY: Initializes a fresh WinRT + COM MTA on the calling worker thread.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
        Ok(Self(PhantomData))
    }
}

impl Drop for WinrtMta {
    fn drop(&mut self) {
        // SAFETY: PhantomData<*const ()> keeps this guard on its initializing thread,
        // balancing the successful RoInitialize call after thread-local objects drop.
        unsafe { RoUninitialize() };
    }
}

/// RAII COM multithreaded apartment guard bound to its initializing worker thread.
#[derive(Debug)]
pub(crate) struct ComMta(PhantomData<*const ()>);

impl ComMta {
    pub(crate) fn enter() -> Result<Self> {
        // SAFETY: Initializes a fresh COM MTA on the calling worker thread.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
        Ok(Self(PhantomData))
    }
}

impl Drop for ComMta {
    fn drop(&mut self) {
        // SAFETY: PhantomData<*const ()> keeps this guard on its initializing thread,
        // balancing the successful CoInitializeEx call after thread-local objects drop.
        unsafe { CoUninitialize() };
    }
}
