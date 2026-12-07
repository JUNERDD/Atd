use super::Object;
#[path = "acl_inheritance.rs"]
mod inheritance;
use crate::{
    native::{Local, check, status, wide},
    policy::invalid,
};
use inheritance::Ace;
pub(crate) use inheritance::{Label, LowSource, MicOwner};
use std::{io, ptr, slice};
use windows_sys::Win32::Security::{
    ACL, ACL_REVISION, AddMandatoryAce,
    Authorization::{
        ConvertSidToStringSidW, ConvertStringSidToSidW, GetSecurityInfo, SE_FILE_OBJECT,
    },
    GetAce, InitializeAcl, LABEL_SECURITY_INFORMATION, PSID, SYSTEM_MANDATORY_LABEL_ACE,
};
use windows_sys::Win32::System::SystemServices::{
    SYSTEM_MANDATORY_LABEL_ACE_TYPE, SYSTEM_MANDATORY_LABEL_NO_WRITE_UP,
};

pub(crate) fn sid_text(sid: PSID) -> io::Result<String> {
    let mut text = ptr::null_mut();
    // SAFETY: the caller retains a SID returned by Windows.
    check(unsafe { ConvertSidToStringSidW(sid, &mut text) })?;
    let _allocation = Local(text.cast());
    let mut length = 0;
    // SAFETY: the API returns a NUL-terminated allocation.
    unsafe {
        while *text.add(length) != 0 {
            length += 1;
        }
        String::from_utf16(slice::from_raw_parts(text, length))
    }
    .map_err(io::Error::other)
}

pub(crate) fn parse_sid(text: &str) -> io::Result<Local> {
    let mut sid = ptr::null_mut();
    // SAFETY: input is NUL-terminated and the output is LocalFree-owned on success.
    check(unsafe { ConvertStringSidToSidW(wide(text).as_ptr(), &mut sid) })?;
    Ok(Local(sid))
}

impl Object {
    pub(crate) fn label(&self) -> io::Result<Label> {
        let mut sd = Local(ptr::null_mut());
        let mut acl: *mut ACL = ptr::null_mut();
        // SAFETY: ACL is backed by the security descriptor allocation for the lifetime of this call.
        status(unsafe {
            GetSecurityInfo(
                self.handle(),
                SE_FILE_OBJECT,
                LABEL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut acl,
                &mut sd.0,
            )
        })?;
        let mut label = Vec::new();
        if !acl.is_null() {
            // SAFETY: Windows supplied the valid label ACL and ACE offsets.
            unsafe {
                for index in 0..u32::from((*acl).AceCount) {
                    let mut value = ptr::null_mut();
                    check(GetAce(acl, index, &mut value))?;
                    let ace = &*value.cast::<SYSTEM_MANDATORY_LABEL_ACE>();
                    if u32::from(ace.Header.AceType) != SYSTEM_MANDATORY_LABEL_ACE_TYPE {
                        return Err(invalid("unexpected NTFS integrity ACE"));
                    }
                    label.push(Ace {
                        flags: ace.Header.AceFlags.into(),
                        mask: ace.Mask,
                        sid: sid_text(ptr::addr_of!(ace.SidStart).cast_mut().cast())?,
                    });
                }
            }
        }
        Ok(Label(label))
    }

    #[cfg(test)]
    pub(crate) fn set_low(&self) -> io::Result<()> {
        self.restore_label(&Label::direct_low(self.directory()))
    }

    /// Recover the exact temporary Low label, or an old interrupted Low-to-empty transition.
    /// A new-format journal never wrote explicit Medium on its way to an unlabelled object.
    pub(crate) fn recover_label(
        &self,
        original: &Label,
        expected: Option<LowSource>,
        legacy_medium: bool,
    ) -> io::Result<()> {
        let current = self.label()?;
        let intermediate = matches!(current.0.as_slice(), [ace] if ace.sid == "S-1-16-8192"
            && ace.mask == SYSTEM_MANDATORY_LABEL_NO_WRITE_UP && ace.flags == 0);
        if current.matches_low(self.directory(), expected)
            || (legacy_medium && original.0.is_empty() && intermediate)
        {
            self.replace_label(&current, original)?;
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn restore_label(&self, label: &Label) -> io::Result<()> {
        self.replace_label(&self.label()?, label)
    }

    pub(crate) fn replace_label(&self, observed: &Label, label: &Label) -> io::Result<()> {
        if self.label()? != *observed {
            return Err(invalid("sandbox integrity label changed before update"));
        }
        if observed == label {
            return Ok(());
        }
        // The null-SACL fallback is another encoding of the same empty final label.
        // Recheck our prior observation before each write, including after a failed first form.
        let written = self.write_label(label);
        let actual = self.label()?;
        if actual == *label {
            return Ok(());
        }
        if !label.0.is_empty() {
            written?;
        } else if actual == *observed {
            self.set_acl(LABEL_SECURITY_INFORMATION, ptr::null())?;
        } else {
            return Err(invalid("sandbox integrity label changed while clearing it"));
        }
        if self.label()? != *label {
            return Err(invalid(
                "NTFS integrity label did not match its requested value",
            ));
        }
        Ok(())
    }

    fn write_label(&self, label: &Label) -> io::Result<()> {
        // A Windows ACL is limited to 65535 bytes. Build a properly aligned ACL from validated
        // Windows SIDs rather than handing serialized bytes from disk to a security API.
        let size = 8 + label.0.len() * 80;
        if size >= u16::MAX as usize {
            return Err(invalid("NTFS integrity ACL is too large"));
        }
        let mut buffer = vec![0u32; size.div_ceil(4)];
        let acl: *mut ACL = buffer.as_mut_ptr().cast();
        // SAFETY: aligned writable storage fits size bytes.
        check(unsafe { InitializeAcl(acl, size as u32, ACL_REVISION) })?;
        for ace in &label.0 {
            if !ace.sid.starts_with("S-1-16-") {
                return Err(invalid("unexpected integrity SID"));
            }
            let sid = parse_sid(&ace.sid)?;
            // SAFETY: both ACL and validated SID backing storage remain live.
            check(unsafe { AddMandatoryAce(acl, ACL_REVISION, ace.flags, ace.mask, sid.0) })?;
        }
        self.set_acl(LABEL_SECURITY_INFORMATION, acl)
    }
}
