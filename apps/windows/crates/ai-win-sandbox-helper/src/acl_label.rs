use super::Object;
#[path = "acl_inheritance.rs"]
mod inheritance;
use crate::{
    native::{Local, check, status, wide},
    policy::invalid,
};
use serde::{Deserialize, Serialize};
use std::{io, ptr, slice};
use windows_sys::Win32::Security::{
    ACL, ACL_REVISION, AddMandatoryAce,
    Authorization::{
        ConvertSidToStringSidW, ConvertStringSidToSidW, GetSecurityInfo, SE_FILE_OBJECT,
        SetSecurityInfo,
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

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Label(Vec<Ace>);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Ace {
    flags: u32,
    mask: u32,
    sid: String,
}

impl Label {
    pub(crate) fn temporary_low(&self) -> bool {
        matches!(self.0.as_slice(), [ace] if ace.sid == "S-1-16-4096" && ace.mask == SYSTEM_MANDATORY_LABEL_NO_WRITE_UP)
    }

    pub(crate) fn inherited(&self, directory: bool) -> Self {
        Self(
            self.0
                .iter()
                .filter_map(|ace| {
                    inheritance::child_flags(ace.flags, directory).map(|flags| Ace {
                        flags,
                        ..ace.clone()
                    })
                })
                .collect(),
        )
    }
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

    pub(crate) fn set_low(&self) -> io::Result<()> {
        self.restore_label(&Label(vec![Ace {
            flags: self.inheritance(),
            mask: SYSTEM_MANDATORY_LABEL_NO_WRITE_UP,
            sid: "S-1-16-4096".into(),
        }]))
    }

    pub(crate) fn restore_label(&self, label: &Label) -> io::Result<()> {
        if label.0.is_empty() {
            let current = self.label()?;
            if current == *label {
                return Ok(());
            }
            if current.temporary_low() {
                // Unlabelled objects have implicit Medium integrity. Restore that protection
                // first so even a failed or interrupted label removal cannot retain our Low MIC.
                self.write_label(
                    &Label(vec![Ace {
                        flags: 0,
                        mask: SYSTEM_MANDATORY_LABEL_NO_WRITE_UP,
                        sid: "S-1-16-8192".into(),
                    }]),
                    false,
                )?;
            }
        }
        let written = self.write_label(label, false);
        if written.is_ok() && self.label()? == *label {
            return Ok(());
        }
        if label.0.is_empty() {
            self.write_label(label, true)?;
        } else {
            written?;
        }
        if self.label()? == *label {
            Ok(())
        } else {
            Err(invalid(
                "NTFS integrity label did not match its requested value",
            ))
        }
    }

    fn write_label(&self, label: &Label, null_sacl: bool) -> io::Result<()> {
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
        let sacl = if null_sacl { ptr::null() } else { acl };
        // SAFETY: the constructed ACL is retained, and this handle identifies only the pinned
        // filesystem object. A MAXIMUM_ALLOWED directory handle suppresses subtree propagation.
        status(unsafe {
            SetSecurityInfo(
                self.handle(),
                SE_FILE_OBJECT,
                LABEL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
                sacl,
            )
        })
    }
}
