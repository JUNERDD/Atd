use std::{
    io,
    mem::size_of,
    os::windows::io::AsRawHandle,
    ptr::{null, null_mut},
    slice,
};

use windows_sys::Win32::{
    Foundation::HANDLE,
    Security::{
        ACL,
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            GetSecurityInfo, SDDL_REVISION_1, SE_FILE_OBJECT, SetSecurityInfo,
        },
        DACL_SECURITY_INFORMATION, EqualSid, GetSecurityDescriptorControl,
        GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, GetTokenInformation, IsWellKnownSid,
        OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, SE_DACL_PROTECTED,
        SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser, WinBuiltinAdministratorsSid,
        WinLocalSystemSid,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

use crate::native::{Local, check, owned, status, wide};

pub(crate) fn current_user_sid() -> io::Result<String> {
    let mut token = null_mut();
    // SAFETY: GetCurrentProcess returns a pseudohandle; token points to a valid output.
    check(unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) })?;
    let token = owned(token)?;
    let mut needed = 0;
    // SAFETY: A null buffer and zero size ask Windows for the required byte count.
    unsafe { GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut needed) };
    if needed < size_of::<TOKEN_USER>() as u32 {
        return Err(io::Error::last_os_error());
    }
    // A usize buffer provides the alignment of the embedded pointer in TOKEN_USER.
    let mut data = vec![0usize; (needed as usize).div_ceil(size_of::<usize>())];
    // SAFETY: The buffer is aligned and has at least the queried number of bytes.
    check(unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            data.as_mut_ptr().cast(),
            needed,
            &mut needed,
        )
    })?;
    let mut sid = null_mut();
    // SAFETY: GetTokenInformation initialized the TOKEN_USER and its embedded SID.
    check(unsafe {
        ConvertSidToStringSidW((*data.as_ptr().cast::<TOKEN_USER>()).User.Sid, &mut sid)
    })?;
    let _allocation = Local(sid.cast());
    let mut len = 0;
    // SAFETY: ConvertSidToStringSidW returned a valid NUL-terminated string.
    unsafe {
        while *sid.add(len) != 0 {
            len += 1;
        }
        String::from_utf16(slice::from_raw_parts(sid, len))
    }
    .map_err(io::Error::other)
}

pub(super) struct PrivateDescriptor(Local);

impl PrivateDescriptor {
    pub(super) fn new(directory: bool) -> io::Result<Self> {
        let sid = current_user_sid()?;
        let flags = if directory { "OICI" } else { "" };
        let sddl = wide(format!("O:{sid}D:P(A;{flags};FA;;;{sid})"));
        let mut descriptor = null_mut();
        // SAFETY: SDDL is NUL-terminated; the descriptor output is a valid pointer.
        check(unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut(),
            )
        })?;
        Ok(Self(Local(descriptor)))
    }

    pub(super) fn owner(&self) -> io::Result<*mut std::ffi::c_void> {
        let mut owner = null_mut();
        let mut defaulted = 0;
        // SAFETY: The descriptor is owned by self and these outputs are valid.
        check(unsafe { GetSecurityDescriptorOwner(self.0.0, &mut owner, &mut defaulted) })?;
        Ok(owner)
    }

    pub(super) fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.0.0,
            bInheritHandle: 0,
        }
    }

    fn dacl(&self) -> io::Result<*mut ACL> {
        let mut wanted_acl = null_mut();
        let mut present = 0;
        let mut defaulted = 0;
        // SAFETY: The descriptor is valid and the outputs are writable.
        check(unsafe {
            GetSecurityDescriptorDacl(self.0.0, &mut present, &mut wanted_acl, &mut defaulted)
        })?;
        if present == 0 || wanted_acl.is_null() {
            return Err(io::Error::other("private descriptor is missing its DACL"));
        }
        Ok(wanted_acl)
    }

    pub(super) fn matches(&self, file: HANDLE) -> io::Result<bool> {
        let wanted_owner = self.owner()?;
        let wanted_acl = self.dacl()?;

        let mut existing_owner = null_mut();
        let mut existing_acl = null_mut();
        let mut existing = Local(null_mut());
        // SAFETY: file is retained by the caller; GetSecurityInfo allocates the returned descriptor.
        status(unsafe {
            GetSecurityInfo(
                file,
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut existing_owner,
                null_mut(),
                &mut existing_acl,
                null_mut(),
                &mut existing.0,
            )
        })?;
        // The owner can change the DACL. An elevated token can use Administrators as the
        // default owner of newly created files, even when their DACL is user-private.
        if existing_owner.is_null()
            // SAFETY: Both non-null SIDs remain valid through their respective descriptors.
            || unsafe {
                EqualSid(wanted_owner, existing_owner) == 0
                    && IsWellKnownSid(existing_owner, WinBuiltinAdministratorsSid) == 0
                    && IsWellKnownSid(existing_owner, WinLocalSystemSid) == 0
            }
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "the private storage path is owned by another Windows user",
            ));
        }
        let mut control = 0;
        let mut revision = 0;
        // SAFETY: existing owns a valid descriptor and the outputs are distinct.
        check(unsafe { GetSecurityDescriptorControl(existing.0, &mut control, &mut revision) })?;
        Ok(control & SE_DACL_PROTECTED != 0
            && !existing_acl.is_null()
            // SAFETY: The ACLs are non-null and kept alive by their descriptors.
            && unsafe { acl_bytes(existing_acl) == acl_bytes(wanted_acl) })
    }

    /// Directory callers must open with MAXIMUM_ALLOWED so existing children are unaffected.
    pub(super) fn protect(&self, file: HANDLE) -> io::Result<()> {
        if self.matches(file)? {
            return Ok(());
        }
        let wanted_acl = self.dacl()?;
        // SAFETY: file and the desired ACL remain valid through the call.
        status(unsafe {
            SetSecurityInfo(
                file,
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                wanted_acl,
                null(),
            )
        })
    }
}

unsafe fn acl_bytes<'a>(acl: *const ACL) -> &'a [u8] {
    // SAFETY: The caller retains a valid ACL for the entire borrow and Windows supplied AclSize.
    unsafe { slice::from_raw_parts(acl.cast::<u8>(), usize::from((*acl).AclSize)) }
}
