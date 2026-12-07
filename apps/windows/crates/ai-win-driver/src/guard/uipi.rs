use std::{
    mem::MaybeUninit,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows::Win32::{
    Foundation::{E_FAIL, HANDLE},
    Security::{
        EqualSid, GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, PSID,
        TOKEN_ELEVATION, TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TOKEN_USER, TokenElevation,
        TokenIntegrityLevel, TokenUser,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

type Result<T> = windows::core::Result<T>;

fn token(process: HANDLE) -> Result<OwnedHandle> {
    // SAFETY: The API initializes the output handle on success and transfers ownership.
    unsafe {
        let mut handle = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut handle)?;
        Ok(OwnedHandle::from_raw_handle(handle.0))
    }
}

fn token_info(
    token: &OwnedHandle,
    class: windows::Win32::Security::TOKEN_INFORMATION_CLASS,
) -> Result<Box<[usize]>> {
    // SAFETY: The probe requests only a size. The second buffer has native alignment, sufficient
    // space, and does not move while its internal SID pointers are in use.
    unsafe {
        let mut bytes = 0;
        let handle = HANDLE(token.as_raw_handle());
        let _ = GetTokenInformation(handle, class, None, 0, &mut bytes);
        if bytes == 0 || bytes > 65536 {
            return Err(windows::core::Error::from_hresult(E_FAIL));
        }
        let mut buffer =
            vec![0_usize; (bytes as usize).div_ceil(size_of::<usize>())].into_boxed_slice();
        GetTokenInformation(
            handle,
            class,
            Some(buffer.as_mut_ptr().cast()),
            bytes,
            &mut bytes,
        )?;
        Ok(buffer)
    }
}

fn integrity(token: &OwnedHandle) -> Result<u32> {
    let info = token_info(token, TokenIntegrityLevel)?;
    // SAFETY: TokenIntegrityLevel returns TOKEN_MANDATORY_LABEL holding a valid SID within info.
    unsafe {
        let sid = (*info.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        let count = *GetSidSubAuthorityCount(sid);
        if count == 0 {
            return Err(windows::core::Error::from_hresult(E_FAIL));
        }
        Ok(*GetSidSubAuthority(sid, u32::from(count - 1)))
    }
}

fn elevated(token: &OwnedHandle) -> Result<bool> {
    let mut data = MaybeUninit::<TOKEN_ELEVATION>::uninit();
    // SAFETY: The requested token class writes exactly TOKEN_ELEVATION before reporting success.
    unsafe {
        GetTokenInformation(
            HANDLE(token.as_raw_handle()),
            TokenElevation,
            Some(data.as_mut_ptr().cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut 0,
        )?;
        Ok(data.assume_init().TokenIsElevated != 0)
    }
}

fn user_sid(info: &[usize]) -> PSID {
    // SAFETY: The only callers pass a successful TokenUser buffer and keep it alive for use.
    unsafe { (*info.as_ptr().cast::<TOKEN_USER>()).User.Sid }
}

pub(super) fn allowed(process: HANDLE) -> Result<bool> {
    // SAFETY: GetCurrentProcess returns a process pseudo-handle and carries no ownership.
    let own = token(unsafe { GetCurrentProcess() })?;
    let peer = token(process)?;
    let own_user = token_info(&own, TokenUser)?;
    let peer_user = token_info(&peer, TokenUser)?;
    // SAFETY: Both SID pointers remain valid for this comparison.
    unsafe { EqualSid(user_sid(&own_user), user_sid(&peer_user))? };
    Ok(integrity(&peer)? <= integrity(&own)? && (!elevated(&peer)? || elevated(&own)?))
}
