use std::{
    io,
    os::windows::io::{AsRawHandle, OwnedHandle},
    ptr,
};

use windows_sys::Win32::{
    Foundation::{HANDLE, WAIT_ABANDONED_0, WAIT_OBJECT_0},
    Security::{
        Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1},
        SECURITY_ATTRIBUTES,
    },
    System::Threading::{
        CreateMutexW, INFINITE, ReleaseMutex, WaitForMultipleObjects, WaitForSingleObject,
    },
};

use crate::{
    native::{Local, check, owned, wide},
    storage::current_user_sid,
};

pub(crate) struct Lock(OwnedHandle);

impl Lock {
    pub(crate) fn acquire(id: &str, owner: Option<HANDLE>) -> io::Result<Self> {
        let user = current_user_sid()?;
        let name = wide(format!(r"Global\Atd.Sandbox.Acl.{user}.{id}"));
        let sddl = wide(format!("D:P(A;;GA;;;{user})"));
        let mut sd = Local(ptr::null_mut());
        // SAFETY: SDDL is NUL-terminated and sd receives the LocalFree allocation.
        check(unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut sd.0,
                ptr::null_mut(),
            )
        })?;
        let security = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0,
            bInheritHandle: 0,
        };
        // SAFETY: Both named mutex arguments remain valid through the call, and the returned
        // handle is noninheritable.
        let lock = owned(unsafe { CreateMutexW(&security, 0, name.as_ptr()) })?;
        if let Some(owner) = owner {
            let handles = [owner, lock.as_raw_handle()];
            // SAFETY: Both handles have SYNCHRONIZE. Prioritize cancellation over mutex ownership.
            let result = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) };
            if result == WAIT_OBJECT_0 {
                return Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "sandbox owner exited during ACL setup",
                ));
            }
            if result != WAIT_OBJECT_0 + 1 && result != WAIT_ABANDONED_0 + 1 {
                return Err(io::Error::last_os_error());
            }
        } else {
            // SAFETY: CreateMutexW supplied a waitable mutex handle.
            match unsafe { WaitForSingleObject(lock.as_raw_handle(), INFINITE) } {
                WAIT_OBJECT_0 | WAIT_ABANDONED_0 => {}
                _ => return Err(io::Error::last_os_error()),
            }
        }
        Ok(Self(lock))
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        // SAFETY: Successful construction acquired the mutex on this thread.
        unsafe { ReleaseMutex(self.0.as_raw_handle()) };
    }
}
