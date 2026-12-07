use crate::command::AddToAtd;
use std::{
    ffi::c_void,
    sync::atomic::{AtomicUsize, Ordering},
};
use windows::Win32::UI::Shell::IExplorerCommand;
use windows::{
    Win32::{
        Foundation::{CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_POINTER, S_FALSE, S_OK},
        System::Com::{IClassFactory, IClassFactory_Impl},
    },
    core::{BOOL, GUID, HRESULT, IUnknown, Interface, Ref, Result, implement},
};

const RELEASE: GUID = GUID::from_u128(0x3083fff9_d106_4869_85c7_1b93269c07a8);
const DEVELOPMENT: GUID = GUID::from_u128(0x872d9514_14d4_417b_9cdf_32a319d16892);
pub const CLASS: GUID = if cfg!(debug_assertions) {
    DEVELOPMENT
} else {
    RELEASE
};
static LIVE: AtomicUsize = AtomicUsize::new(0);
static LOCKS: AtomicUsize = AtomicUsize::new(0);

pub struct Lifetime;
impl Lifetime {
    pub fn new() -> Self {
        LIVE.fetch_add(1, Ordering::Relaxed);
        Self
    }
}
impl Drop for Lifetime {
    fn drop(&mut self) {
        LIVE.fetch_sub(1, Ordering::Release);
    }
}

#[implement(IClassFactory)]
struct Factory {
    _life: Lifetime,
}

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<IUnknown>,
        iid: *const GUID,
        out: *mut *mut c_void,
    ) -> Result<()> {
        if out.is_null() {
            return Err(E_POINTER.into());
        }
        // SAFETY: COM supplies a writable output pointer.
        unsafe {
            out.write(std::ptr::null_mut());
        }
        if outer.as_ref().is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        if iid.is_null() {
            return Err(E_POINTER.into());
        }
        let command: IExplorerCommand = AddToAtd::new().into();
        // SAFETY: The requested GUID and COM output are valid for this call. QueryInterface owns
        // the new reference and releases our temporary reference independently.
        unsafe { command.query(iid, out).ok() }
    }

    fn LockServer(&self, lock: BOOL) -> Result<()> {
        if lock.as_bool() {
            LOCKS.fetch_add(1, Ordering::Relaxed);
        } else {
            let _ = LOCKS.try_update(Ordering::Release, Ordering::Relaxed, |value| {
                value.checked_sub(1)
            });
        }
        Ok(())
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn DllGetClassObject(
    class: *const GUID,
    iid: *const GUID,
    out: *mut *mut c_void,
) -> HRESULT {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: COM passes a writable pointer-sized output location.
    unsafe {
        out.write(std::ptr::null_mut());
    }
    if class.is_null() || iid.is_null() {
        return E_POINTER;
    }
    // SAFETY: COM passes both GUIDs by reference for the duration of this call.
    if unsafe { *class } != CLASS {
        return CLASS_E_CLASSNOTAVAILABLE;
    }
    let factory: IClassFactory = Factory {
        _life: Lifetime::new(),
    }
    .into();
    // SAFETY: The IID is live and the output was verified above.
    unsafe { factory.query(iid, out) }
}

#[unsafe(no_mangle)]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    if LIVE.load(Ordering::Acquire) == 0 && LOCKS.load(Ordering::Acquire) == 0 {
        S_OK
    } else {
        S_FALSE
    }
}
