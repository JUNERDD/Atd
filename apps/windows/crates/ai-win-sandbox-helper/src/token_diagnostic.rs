use std::{
    ffi::OsString,
    io,
    os::windows::io::{AsRawHandle, OwnedHandle},
    ptr,
};

use serde::Serialize;
use windows_sys::Win32::{
    Foundation::HANDLE,
    Security::{
        CreateRestrictedToken, CreateWellKnownSid, DISABLE_MAX_PRIVILEGE, EqualSid,
        GetTokenInformation, IsTokenRestricted, SECURITY_MAX_SID_SIZE, SID_AND_ATTRIBUTES,
        SetTokenInformation, TOKEN_ADJUST_DEFAULT, TOKEN_DUPLICATE, TOKEN_MANDATORY_LABEL,
        TOKEN_QUERY, TokenIntegrityLevel, WELL_KNOWN_SID_TYPE, WinLowLabelSid,
        WinRestrictedCodeSid,
    },
    System::{
        SystemServices::SE_GROUP_INTEGRITY,
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
};

use crate::native::{check, owned, stage};

const SID_WORDS: usize = SECURITY_MAX_SID_SIZE as usize / size_of::<u32>();

#[repr(C)]
#[derive(Default)]
struct IntegrityBuffer {
    label: TOKEN_MANDATORY_LABEL,
    sid: [u32; SID_WORDS],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TokenReport {
    low_integrity: bool,
    restricted: bool,
}

pub(crate) fn run(args: &[OsString]) -> Result<u32, Box<dyn std::error::Error>> {
    if !args.is_empty() {
        return Err("token-diagnostic accepts no arguments".into());
    }
    println!("{}", serde_json::to_string(&probe()?)?);
    Ok(0)
}

fn probe() -> io::Result<TokenReport> {
    let mut current = ptr::null_mut();
    // SAFETY: GetCurrentProcess returns a valid pseudohandle and current is writable.
    check(unsafe {
        OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT,
            &mut current,
        )
    })?;
    let current = owned(current)?;

    // Only the duplicate is changed. Neither the process nor its threads adopt this token.
    let restricted_token = stage("CreateRestrictedToken", restrict(current.as_raw_handle()))?;
    let token = restricted_token.as_raw_handle();
    let low_integrity = stage("verify token integrity", set_and_query_low_integrity(token))?;
    // SAFETY: token is live and was opened with TOKEN_QUERY. Zero cannot count as evidence.
    let restricted = unsafe { IsTokenRestricted(token) } != 0;
    Ok(TokenReport {
        low_integrity,
        restricted,
    })
}

fn restrict(current: HANDLE) -> io::Result<OwnedHandle> {
    let mut sid = [0; SID_WORDS];
    write_sid(WinRestrictedCodeSid, &mut sid)?;
    let entry = SID_AND_ATTRIBUTES {
        Sid: sid.as_mut_ptr().cast(),
        Attributes: 0,
    };
    let mut result = ptr::null_mut();
    // SAFETY: current has TOKEN_DUPLICATE, the restriction entry points into the live SID
    // buffer, and empty optional arrays have null pointers and zero lengths.
    check(unsafe {
        CreateRestrictedToken(
            current,
            DISABLE_MAX_PRIVILEGE,
            0,
            ptr::null(),
            0,
            ptr::null(),
            1,
            &entry,
            &mut result,
        )
    })?;
    owned(result)
}

fn set_and_query_low_integrity(token: HANDLE) -> io::Result<bool> {
    let mut requested = IntegrityBuffer::default();
    let sid_len = write_sid(WinLowLabelSid, &mut requested.sid)?;
    requested.label.Label = SID_AND_ATTRIBUTES {
        Sid: requested.sid.as_ptr().cast_mut().cast(),
        Attributes: SE_GROUP_INTEGRITY as u32,
    };
    // SAFETY: token has TOKEN_ADJUST_DEFAULT. The label and its SID are in the same valid buffer.
    check(unsafe {
        SetTokenInformation(
            token,
            TokenIntegrityLevel,
            ptr::from_ref(&requested).cast(),
            size_of::<TOKEN_MANDATORY_LABEL>() as u32 + sid_len,
        )
    })?;

    let mut observed = IntegrityBuffer::default();
    let mut returned = 0;
    // SAFETY: token has TOKEN_QUERY and observed has space and alignment for the label and SID.
    check(unsafe {
        GetTokenInformation(
            token,
            TokenIntegrityLevel,
            ptr::from_mut(&mut observed).cast(),
            size_of::<IntegrityBuffer>() as u32,
            &mut returned,
        )
    })?;
    let sid = observed.label.Label.Sid;
    if sid.is_null() {
        return Ok(false);
    }
    // SAFETY: The returned SID belongs to observed and the low SID still belongs to requested.
    Ok(unsafe { EqualSid(sid, requested.label.Label.Sid) } != 0)
}

fn write_sid(kind: WELL_KNOWN_SID_TYPE, output: &mut [u32; SID_WORDS]) -> io::Result<u32> {
    let mut length = size_of_val(output) as u32;
    // SAFETY: output is DWORD-aligned and holds SECURITY_MAX_SID_SIZE writable bytes.
    check(unsafe {
        CreateWellKnownSid(
            kind,
            ptr::null_mut(),
            output.as_mut_ptr().cast(),
            &mut length,
        )
    })?;
    Ok(length)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_creates_a_low_integrity_token_with_restricting_sids() {
        let result = probe().expect("query the isolated diagnostic token");
        assert!(result.low_integrity);
        assert!(result.restricted);
    }

    #[test]
    fn command_rejects_arguments() {
        let error = run(&["--policy".into(), "worker".into()]).unwrap_err();
        assert_eq!(error.to_string(), "token-diagnostic accepts no arguments");
    }
}
