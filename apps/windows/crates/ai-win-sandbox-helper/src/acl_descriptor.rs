use super::Object;
use crate::native::{Local, check, status};
use std::{io, ptr};
use windows_sys::{
    Wdk::Storage::FileSystem::NtSetSecurityObject,
    Win32::{
        Foundation::RtlNtStatusToDosError,
        Security::{
            ACL,
            Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
            DACL_SECURITY_INFORMATION, GetSecurityDescriptorControl, InitializeSecurityDescriptor,
            SE_DACL_AUTO_INHERIT_REQ, SE_DACL_AUTO_INHERITED, SE_DACL_PROTECTED,
            SE_SACL_AUTO_INHERIT_REQ, SE_SACL_AUTO_INHERITED, SE_SACL_PROTECTED,
            SECURITY_DESCRIPTOR, SetSecurityDescriptorControl, SetSecurityDescriptorDacl,
            SetSecurityDescriptorSacl,
        },
        System::SystemServices::SECURITY_DESCRIPTOR_REVISION,
    },
};

impl Object {
    /// Submit only the selected ACL to the pinned file object. Files already present below a
    /// directory are updated by the no-follow walk; new children inherit normally on creation.
    /// NtSetSecurityObject does not enumerate a subtree or need DELETE/list-directory access.
    pub(super) fn set_acl(&self, information: u32, acl: *const ACL) -> io::Result<()> {
        let mut descriptor = SECURITY_DESCRIPTOR::default();
        let sd = ptr::from_mut(&mut descriptor).cast();
        // SAFETY: sd is aligned, writable, and large enough for an absolute descriptor.
        check(unsafe { InitializeSecurityDescriptor(sd, SECURITY_DESCRIPTOR_REVISION) })?;
        let mut current = Local(ptr::null_mut());
        let mut flags = 0;
        let mut revision = 0;
        // SAFETY: the requested descriptor is LocalFree-owned and retained through the query.
        status(unsafe {
            GetSecurityInfo(
                self.handle(),
                SE_FILE_OBJECT,
                information,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut current.0,
            )
        })?;
        // SAFETY: the descriptor and both outputs remain valid.
        check(unsafe { GetSecurityDescriptorControl(current.0, &mut flags, &mut revision) })?;
        let mask = if information == DACL_SECURITY_INFORMATION {
            SE_DACL_AUTO_INHERITED | SE_DACL_AUTO_INHERIT_REQ | SE_DACL_PROTECTED
        } else {
            SE_SACL_AUTO_INHERITED | SE_SACL_AUTO_INHERIT_REQ | SE_SACL_PROTECTED
        };
        // SAFETY: mutate only inheritance control bits in the initialized absolute descriptor.
        check(unsafe { SetSecurityDescriptorControl(sd, mask, flags & mask) })?;
        // SAFETY: the caller keeps the validated ACL (or a null label SACL) alive for both calls.
        check(unsafe {
            if information == DACL_SECURITY_INFORMATION {
                SetSecurityDescriptorDacl(sd, 1, acl, 0)
            } else {
                SetSecurityDescriptorSacl(sd, 1, acl, 0)
            }
        })?;
        // SAFETY: sd and its referenced ACL are live, and handle has the required security rights.
        let nt_status = unsafe { NtSetSecurityObject(self.handle(), information, sd) };
        if nt_status < 0 {
            // SAFETY: the input is the NTSTATUS from the immediately preceding system call.
            return Err(io::Error::from_raw_os_error(
                unsafe { RtlNtStatusToDosError(nt_status) } as i32,
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
impl Object {
    pub(crate) fn dacl_sddl(&self) -> io::Result<String> {
        use windows_sys::Win32::Security::Authorization::{
            ConvertSecurityDescriptorToStringSecurityDescriptorW, SDDL_REVISION_1,
        };
        let (descriptor, _) = self.dacl()?;
        let mut text = ptr::null_mut();
        let mut length = 0;
        // SAFETY: descriptor is live and the returned string is LocalFree-owned.
        check(unsafe {
            ConvertSecurityDescriptorToStringSecurityDescriptorW(
                descriptor.0,
                SDDL_REVISION_1,
                DACL_SECURITY_INFORMATION,
                &mut text,
                &mut length,
            )
        })?;
        let _allocation = Local(text.cast());
        // SAFETY: the API supplied a terminated allocation of the returned length.
        let units = unsafe { std::slice::from_raw_parts(text, length as usize) };
        String::from_utf16(units.strip_suffix(&[0]).unwrap_or(units)).map_err(io::Error::other)
    }
}
