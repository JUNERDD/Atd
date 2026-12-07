use sha2::{Digest, Sha256};
use std::{fs::File, mem::size_of, os::windows::io::AsRawHandle, path::Path};
use windows::{
    Win32::{
        Foundation::{HANDLE, HWND},
        Security::WinTrust::*,
    },
    core::{HSTRING, PCWSTR},
};

pub(super) fn pin(encoded: &str) -> Option<[u8; 32]> {
    if encoded.len() != 64
        || !encoded
            .bytes()
            .all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
    {
        return None;
    }
    let mut digest = [0; 32];
    for (byte, pair) in digest.iter_mut().zip(encoded.as_bytes().as_chunks::<2>().0) {
        let hex = std::str::from_utf8(pair).ok()?;
        *byte = u8::from_str_radix(hex, 16).ok()?;
    }
    Some(digest)
}

pub(super) fn matches(path: &Path, expected: &[u8; 32]) -> bool {
    let Ok(image) = File::open(path) else {
        return false;
    };
    let path = HSTRING::from(path.as_os_str());
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(path.as_ptr()),
        hFile: HANDLE(image.as_raw_handle()),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUnionChoice: WTD_CHOICE_FILE,
        dwUIChoice: WTD_UI_NONE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: The path, image handle and policy live through both verification and closure. The
    // signer certificate is read only while the returned trust state is live.
    unsafe {
        let trusted = WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast()) == 0;
        let pinned = trusted && signer_matches(data.hWVTStateData, expected);
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        let _ = WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast());
        pinned
    }
}

unsafe fn signer_matches(state: HANDLE, expected: &[u8; 32]) -> bool {
    // SAFETY: The caller owns a successful, live WinVerifyTrust state. WTHelper returns borrowed
    // pointers into that state, all checked before dereference.
    unsafe {
        let provider = WTHelperProvDataFromStateData(state);
        if provider.is_null() {
            return false;
        }
        let signer = WTHelperGetProvSignerFromChain(provider, 0, false, 0);
        if signer.is_null() {
            return false;
        }
        let cert = WTHelperGetProvCertFromChain(signer, 0);
        let Some(context) = cert.as_ref().and_then(|cert| cert.pCert.as_ref()) else {
            return false;
        };
        if context.pbCertEncoded.is_null() || !(1..=64 * 1024).contains(&context.cbCertEncoded) {
            return false;
        }
        let der = std::slice::from_raw_parts(context.pbCertEncoded, context.cbCertEncoded as usize);
        let digest: [u8; 32] = Sha256::digest(der).into();
        digest == *expected
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_a_complete_build_certificate_pin() {
        assert_eq!(pin(&"ab".repeat(32)), Some([0xab; 32]));
        for wrong in [
            "".to_owned(),
            "ab".repeat(31),
            "AB".repeat(32),
            "à".repeat(32),
        ] {
            assert!(pin(&wrong).is_none());
        }
    }
}
