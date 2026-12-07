use super::Object;
use crate::{capsule::is_id, native::wide, policy::invalid};
use std::{io, ptr};
use windows_sys::Win32::{
    Security::{
        Authorization::DENY_ACCESS, FreeSid, Isolation::DeriveAppContainerSidFromAppContainerName,
        PSID,
    },
    Storage::FileSystem::WRITE_OWNER,
    System::SystemServices::ACCESS_DENIED_ACE_TYPE,
};

/// A provenance ACE grants no access. The helper derives this independent SID but never creates
/// or launches its profile. An inherited marker can survive removal of all worker allow ACEs.
pub(crate) struct Marker(PSID);

impl Marker {
    pub(crate) fn new(group: &str) -> io::Result<Self> {
        if !is_id(group) {
            return Err(invalid("invalid writable ACL group"));
        }
        let name = wide(format!("Atd.Integrity.{group}"));
        let mut sid = ptr::null_mut();
        // SAFETY: the name is terminated. Windows returns a SID owned by FreeSid.
        let hr = unsafe { DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid) };
        if hr < 0 {
            return Err(io::Error::other(format!(
                "derive integrity marker SID: {hr:#010x}"
            )));
        }
        Ok(Self(sid))
    }

    pub(crate) fn present(&self, object: &Object) -> io::Result<bool> {
        object.change_ace(self.0, ACCESS_DENIED_ACE_TYPE, false)
    }

    pub(crate) fn place(&self, object: &Object) -> io::Result<()> {
        if !self.present(object)? {
            object.add_ace(self.0, DENY_ACCESS, WRITE_OWNER, object.inheritance())?;
            if !self.present(object)? {
                return Err(invalid("NTFS integrity marker was not retained"));
            }
        }
        Ok(())
    }

    pub(crate) fn clear(&self, object: &Object) -> io::Result<()> {
        object
            .change_ace(self.0, ACCESS_DENIED_ACE_TYPE, true)
            .map(|_| ())
    }
}

impl Drop for Marker {
    fn drop(&mut self) {
        // SAFETY: DeriveAppContainerSidFromAppContainerName returned this owned SID.
        unsafe { FreeSid(self.0) };
    }
}
