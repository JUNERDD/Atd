use std::{
    fs::{File, OpenOptions},
    io,
    os::windows::{
        ffi::OsStrExt,
        fs::OpenOptionsExt,
        io::{AsRawHandle, RawHandle},
    },
    path::Path,
    ptr,
};

use windows_sys::Win32::{
    Foundation::ERROR_DELETE_PENDING,
    Security::{
        ACCESS_ALLOWED_ACE, ACE_HEADER, ACL,
        Authorization::{
            EXPLICIT_ACCESS_W, GRANT_ACCESS, GetSecurityInfo, SE_FILE_OBJECT, SetEntriesInAclW,
            SetSecurityInfo, TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
        },
        CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, DeleteAce, EqualSid, GetAce,
        OBJECT_INHERIT_ACE, PSID,
    },
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_EXECUTE,
        FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, GetFileInformationByHandle, GetFinalPathNameByHandleW,
        GetVolumeInformationByHandleW, READ_CONTROL, WRITE_DAC, WRITE_OWNER,
    },
    System::SystemServices::{ACCESS_ALLOWED_ACE_TYPE, MAXIMUM_ALLOWED},
};

use crate::native::{Local, check, status};

#[path = "acl_identity.rs"]
mod identity;
#[path = "acl_label.rs"]
mod label;
pub(crate) use label::{Label, parse_sid, sid_text};

#[derive(
    Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, serde::Serialize, serde::Deserialize,
)]
pub(crate) struct Id(pub(crate) u32, pub(crate) u64);

impl Id {
    pub(crate) fn lock_name(self) -> String {
        format!("write.{:08x}.{:016x}", self.0, self.1)
    }
}

pub(crate) struct Object {
    file: File,
    info: BY_HANDLE_FILE_INFORMATION,
}

impl Object {
    pub(crate) fn open(path: &Path, write: bool, pin: bool) -> io::Result<Option<Self>> {
        Self::open_path(path, write, pin, false)
    }

    // During rollback only, inspect hard links for the run-specific grant. Never grant a
    // multiply-linked identity, even when its current name is within the requested tree.
    pub(crate) fn open_for_update(
        path: &Path,
        write: bool,
        rollback: bool,
    ) -> io::Result<Option<Self>> {
        // Survey without locking out DELETE, since our second open can request MAXIMUM_ALLOWED.
        let Some(survey) = Self::open_path(path, write, false, rollback)? else {
            return Ok(None);
        };
        let access = Self::update_access(write, survey.directory());
        let file = Self::at_path(path, access, true)?;
        let Some(object) = Self::inspect(file, rollback)? else {
            return Ok(None);
        };
        if object.id() != survey.id() || object.directory() != survey.directory() {
            return Err(crate::policy::invalid(
                "sandbox ACL target changed during open",
            ));
        }
        object.verify_path(path)?;
        Ok(Some(object))
    }

    fn required_access(write: bool) -> u32 {
        READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES | if write { WRITE_OWNER } else { 0 }
    }

    fn update_access(write: bool, directory: bool) -> u32 {
        // SetSecurityInfo with a MAXIMUM_ALLOWED directory handle does not propagate to existing
        // children. Regular files have no children and need only security/attribute rights, even
        // if the file is executing or another hard link already has a data handle.
        if directory {
            MAXIMUM_ALLOWED
        } else {
            Self::required_access(write)
        }
    }

    fn at_path(path: &Path, access: u32, pin: bool) -> io::Result<File> {
        let share = FILE_SHARE_READ | FILE_SHARE_WRITE | if pin { 0 } else { FILE_SHARE_DELETE };
        OpenOptions::new()
            .access_mode(access)
            .share_mode(share)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
    }

    pub(crate) fn open_path(
        path: &Path,
        write: bool,
        pin: bool,
        rollback: bool,
    ) -> io::Result<Option<Self>> {
        let file = Self::at_path(path, Self::required_access(write), pin)?;
        let Some(object) = Self::inspect(file, rollback)? else {
            return Ok(None);
        };
        object.verify_path(path)?;
        Ok(Some(object))
    }

    fn inspect(file: File, rollback: bool) -> io::Result<Option<Self>> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: The file and output structure are valid.
        check(unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) })?;
        if !rollback && info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Ok(None);
        }
        let result = Self { file, info };
        if !rollback && !result.directory() && result.info.nNumberOfLinks != 1 {
            // A file's ACL is shared by all its hard links, including links outside the root.
            return Ok(None);
        }
        Ok(Some(result))
    }

    fn verify_path(&self, path: &Path) -> io::Result<()> {
        let requested = path.as_os_str().encode_wide().collect::<Vec<_>>();
        let mut actual = vec![0u16; requested.len() + 1];
        // SAFETY: The file is live and the output buffer is writable for its reported length.
        let length = unsafe {
            GetFinalPathNameByHandleW(self.handle(), actual.as_mut_ptr(), actual.len() as u32, 0)
        };
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        if length as usize != requested.len() || actual[..requested.len()] != requested {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "sandbox ACL path resolution changed",
            ));
        }
        Ok(())
    }

    pub(crate) fn ensure_private_directory(&self) -> io::Result<()> {
        crate::capsule::verify(&self.file, true)
    }

    pub(crate) fn ensure_ntfs(&self) -> io::Result<()> {
        let mut filesystem = [0u16; 16];
        // SAFETY: The file is live. Unneeded outputs are NULL and filesystem is writable.
        check(unsafe {
            GetVolumeInformationByHandleW(
                self.handle(),
                ptr::null_mut(),
                0,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                filesystem.as_mut_ptr(),
                filesystem.len() as u32,
            )
        })?;
        if !filesystem.starts_with(&[b'N' as u16, b'T' as u16, b'F' as u16, b'S' as u16, 0]) {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "sandbox policy roots require NTFS",
            ));
        }
        Ok(())
    }

    pub(crate) fn created(&self) -> u64 {
        let time = self.info.ftCreationTime;
        (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
    }

    pub(crate) fn single_identity(&self) -> bool {
        self.directory() || self.info.nNumberOfLinks == 1
    }

    pub(crate) fn id(&self) -> Id {
        Id(
            self.info.dwVolumeSerialNumber,
            (u64::from(self.info.nFileIndexHigh) << 32) | u64::from(self.info.nFileIndexLow),
        )
    }

    fn handle(&self) -> RawHandle {
        self.file.as_raw_handle()
    }

    pub(crate) fn traversable(&self) -> bool {
        self.directory() && self.info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0
    }

    pub(crate) fn directory(&self) -> bool {
        self.info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0
    }

    fn inheritance(&self) -> u32 {
        if self.directory() {
            OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
        } else {
            0
        }
    }

    pub(crate) fn grant(&self, sid: PSID, write: bool) -> io::Result<()> {
        let mut permissions = FILE_GENERIC_READ;
        if write {
            permissions |= FILE_GENERIC_WRITE | DELETE;
            if self.directory() {
                permissions |= windows_sys::Win32::Storage::FileSystem::FILE_TRAVERSE;
            }
        } else {
            permissions |= FILE_GENERIC_EXECUTE;
        }
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: permissions,
            grfAccessMode: GRANT_ACCESS,
            // Only writable directories need to grant future children access. Toolchain and
            // input roots are read snapshots; their existing children are granted explicitly.
            grfInheritance: if write { self.inheritance() } else { 0 },
            Trustee: TRUSTEE_W {
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid.cast(),
                ..Default::default()
            },
        };
        let (_sd, old) = self.dacl()?;
        let mut output = Local(ptr::null_mut());
        // SAFETY: The trustee SID and source ACL are live; the API allocates an updated ACL.
        status(unsafe { SetEntriesInAclW(1, &entry, old, ptr::from_mut(&mut output.0).cast()) })?;
        self.set_dacl(output.0.cast())?;
        if !self.has_grant(sid)? {
            return Err(crate::policy::invalid(
                "NTFS sandbox grant did not take effect",
            ));
        }
        Ok(())
    }

    pub(crate) fn has_grant(&self, sid: PSID) -> io::Result<bool> {
        self.change_grant(sid, false)
    }

    pub(crate) fn revoke(&self, sid: PSID) -> io::Result<bool> {
        self.change_grant(sid, true)
    }

    fn change_grant(&self, sid: PSID, revoke: bool) -> io::Result<bool> {
        let (_sd, acl) = match self.dacl() {
            Err(error) if error.raw_os_error() == Some(ERROR_DELETE_PENDING as i32) => {
                return Ok(false);
            }
            other => other?,
        };
        let mut index = 0;
        let mut changed = false;
        // SAFETY: The ACL is backed by the retained descriptor and has been validated by Win32.
        unsafe {
            while index < u32::from((*acl).AceCount) {
                let mut ace = ptr::null_mut();
                check(GetAce(acl, index, &mut ace))?;
                let header = &*ace.cast::<ACE_HEADER>();
                if u32::from(header.AceType) == ACCESS_ALLOWED_ACE_TYPE
                    && EqualSid(
                        ptr::addr_of_mut!((*ace.cast::<ACCESS_ALLOWED_ACE>()).SidStart).cast(),
                        sid,
                    ) != 0
                {
                    if !revoke {
                        return Ok(true);
                    }
                    check(DeleteAce(acl, index))?;
                    changed = true;
                } else {
                    index += 1;
                }
            }
        }
        if changed {
            self.set_dacl(acl)?;
            if self.has_grant(sid)? {
                return Err(crate::policy::invalid("NTFS sandbox grant was not revoked"));
            }
        }
        Ok(changed)
    }

    fn dacl(&self) -> io::Result<(Local, *mut ACL)> {
        let mut sd = Local(ptr::null_mut());
        let mut acl = ptr::null_mut();
        // SAFETY: The returned ACL is backed by the owned security descriptor.
        status(unsafe {
            GetSecurityInfo(
                self.handle(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                &mut acl,
                ptr::null_mut(),
                &mut sd.0,
            )
        })?;
        if acl.is_null() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "sandbox roots require a non-null DACL",
            ));
        }
        Ok((sd, acl))
    }

    fn set_dacl(&self, acl: *const ACL) -> io::Result<()> {
        // SAFETY: The ACL is valid and retained. Every directory passed here was opened with
        // MAXIMUM_ALLOWED for single-object updates. Child discovery belongs to our no-follow walk.
        status(unsafe {
            SetSecurityInfo(
                self.handle(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                acl,
                ptr::null(),
            )
        })
    }
}
