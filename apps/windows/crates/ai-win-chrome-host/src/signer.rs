use sha2::{Digest, Sha256};
use std::{fs::File, io, os::windows::io::AsRawHandle, path::Path};
use windows::{
    Win32::{
        Foundation::{HANDLE, HWND},
        Security::{Cryptography::*, WinTrust::*},
    },
    core::{HSTRING, PCWSTR},
};

use super::identity::denied;

#[derive(Debug)]
pub struct Signer {
    pub organization: String,
    pub fingerprint: String,
}

pub fn trusted_signer(file: &File, path: &Path) -> io::Result<Signer> {
    let name = HSTRING::from(path.as_os_str());
    let mut info = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(name.as_ptr()),
        hFile: HANDLE(file.as_raw_handle()),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_DISABLE_MD2_MD4,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: The held executable, embedded path and policy outlive VERIFY and CLOSE. Read
    // the selected leaf from this verification's own state before it is released.
    unsafe {
        let result = WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast());
        let signer = if result == 0 {
            read_signer(data.hWVTStateData).ok_or_else(denied)
        } else {
            Err(denied())
        };
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast());
        signer
    }
}

unsafe fn read_signer(state: HANDLE) -> Option<Signer> {
    // SAFETY: The trust provider state is valid until WinVerifyTrust(CLOSE). All pointers
    // used below belong to that state and are checked before dereference.
    unsafe {
        let provider = WTHelperProvDataFromStateData(state);
        if provider.is_null() {
            return None;
        }
        let signer = WTHelperGetProvSignerFromChain(provider, 0, false, 0).as_ref()?;
        if signer.csCertChain == 0 {
            return None;
        }
        let cert = signer.pasCertChain.as_ref()?.pCert;
        let context = cert.as_ref()?;
        if context.pbCertEncoded.is_null() || context.cbCertEncoded == 0 {
            return None;
        }
        let encoded =
            std::slice::from_raw_parts(context.pbCertEncoded, context.cbCertEncoded as usize);

        // szOID_ORGANIZATION_NAME selects the certificate's organization attribute even
        // if the common name is different. Do not trust unverified file version resources.
        let oid = szOID_ORGANIZATION_NAME;
        let mut name = [0u16; 256];
        let length = CertGetNameStringW(
            cert,
            CERT_NAME_ATTR_TYPE,
            0,
            Some(oid.as_ptr().cast()),
            Some(&mut name),
        ) as usize;
        let organization = if (2..=name.len()).contains(&length) && name[length - 1] == 0 {
            String::from_utf16(&name[..length - 1]).ok()?
        } else {
            String::new()
        };
        Some(Signer {
            organization,
            fingerprint: format!("{:x}", Sha256::digest(encoded)),
        })
    }
}
