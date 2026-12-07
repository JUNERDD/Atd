use std::{io, ptr::null_mut};

use windows_sys::Win32::{
    Foundation::{GENERIC_ALL, GENERIC_WRITE, HANDLE},
    Security::{
        ACCESS_ALLOWED_ACE, ACE_HEADER,
        Authorization::{ConvertStringSidToSidW, GetSecurityInfo, SE_FILE_OBJECT},
        CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, EqualSid, GetAce, INHERIT_ONLY_ACE,
        IsWellKnownSid, OBJECT_INHERIT_ACE, OWNER_SECURITY_INFORMATION, PSID,
        WinBuiltinAdministratorsSid, WinCreatorOwnerRightsSid, WinCreatorOwnerSid,
        WinLocalSystemSid,
    },
    Storage::FileSystem::{
        DELETE, FILE_APPEND_DATA, FILE_DELETE_CHILD, FILE_WRITE_ATTRIBUTES, FILE_WRITE_DATA,
        FILE_WRITE_EA, WRITE_DAC, WRITE_OWNER,
    },
    System::SystemServices::{ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE},
};

use super::acl::PrivateDescriptor;
use crate::native::{Local, check, status, wide};

#[derive(Clone, Copy)]
pub(super) enum StorageAccess {
    Ancestor,
    Directory,
    Record,
    Secret,
}

pub(super) fn safe(
    file: HANDLE,
    identity: &PrivateDescriptor,
    scope: StorageAccess,
) -> io::Result<()> {
    let mut owner = null_mut();
    let mut acl = null_mut();
    let mut descriptor = Local(null_mut());
    // SAFETY: The caller retains file. Windows allocates the owner and ACL as part of descriptor.
    status(unsafe {
        GetSecurityInfo(
            file,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor.0,
        )
    })?;
    let user = identity.owner()?;
    let installer = trusted_installer()?;
    let trusted = |sid| trusted_sid(sid, user, installer.0);
    if owner.is_null() || acl.is_null() || !trusted(owner) {
        return Err(permission());
    }
    // SAFETY: Both ACL and all ACE records remain valid through the loop.
    for index in 0..unsafe { (*acl).AceCount } {
        let mut entry = null_mut();
        // SAFETY: The index is within the validated Windows ACL and entry is writable.
        check(unsafe { GetAce(acl, u32::from(index), &mut entry) })?;
        // SAFETY: GetAce returned a pointer to an ACE beginning with an ACE_HEADER.
        let header = unsafe { &*entry.cast::<ACE_HEADER>() };
        let flags = u32::from(header.AceFlags);
        let active = flags & INHERIT_ONLY_ACE == 0;
        let inherits = matches!(scope, StorageAccess::Directory)
            && flags & (CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE) != 0;
        if (!active && !inherits) || u32::from(header.AceType) == ACCESS_DENIED_ACE_TYPE {
            continue;
        }
        // Refuse unknown allow semantics rather than guessing the SID offset or condition.
        if u32::from(header.AceType) != ACCESS_ALLOWED_ACE_TYPE {
            return Err(permission());
        }
        let entry = entry.cast::<ACCESS_ALLOWED_ACE>();
        // SAFETY: A validated access-allowed ACE supplies a mask followed by an inline SID.
        let (mask, sid) = unsafe {
            (
                (*entry).Mask,
                std::ptr::addr_of!((*entry).SidStart).cast_mut().cast(),
            )
        };
        // SAFETY: The inline SID remains valid while the security descriptor owns the ACL.
        let (creator, owner_rights) = unsafe {
            (
                !active && IsWellKnownSid(sid, WinCreatorOwnerSid) != 0,
                IsWellKnownSid(sid, WinCreatorOwnerRightsSid) != 0,
            )
        };
        if !creator && !owner_rights && !trusted(sid) && mask & sensitive(scope) != 0 {
            return Err(permission());
        }
    }
    Ok(())
}

fn trusted_installer() -> io::Result<Local> {
    let mut result = Local(null_mut());
    let name = wide("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");
    // SAFETY: The SID string is NUL-terminated and result is a writable LocalAlloc output.
    check(unsafe { ConvertStringSidToSidW(name.as_ptr(), &mut result.0) })?;
    Ok(result)
}

fn trusted_sid(sid: PSID, user: PSID, installer: PSID) -> bool {
    // SAFETY: Callers supply a SID in a live, validated Windows security descriptor.
    unsafe {
        EqualSid(sid, user) != 0
            || EqualSid(sid, installer) != 0
            || IsWellKnownSid(sid, WinLocalSystemSid) != 0
            || IsWellKnownSid(sid, WinBuiltinAdministratorsSid) != 0
    }
}

fn sensitive(scope: StorageAccess) -> u32 {
    let rename = GENERIC_ALL | WRITE_DAC | WRITE_OWNER | DELETE | FILE_DELETE_CHILD;
    match scope {
        // Ordinary Windows volume roots can grant AddSubdirectory on the root while withholding
        // the rights to replace an existing child. Every selected component is checked separately.
        StorageAccess::Ancestor => rename,
        StorageAccess::Directory | StorageAccess::Record => {
            rename
                | GENERIC_WRITE
                | FILE_WRITE_DATA
                | FILE_APPEND_DATA
                | FILE_WRITE_ATTRIBUTES
                | FILE_WRITE_EA
        }
        StorageAccess::Secret => u32::MAX,
    }
}

fn permission() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "storage directory or record allows access by an untrusted Windows principal; choose a private local NTFS directory",
    )
}
