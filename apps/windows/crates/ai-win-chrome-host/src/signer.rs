use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read},
    os::windows::io::AsRawHandle,
    path::Path,
};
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
            fingerprint: certificate_fingerprint(context)?,
        })
    }
}

pub fn appx_signature_matches(file: &File, fingerprint: &str) -> io::Result<()> {
    const LIMIT: u64 = 1024 * 1024;
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes)?;
    let signature = bytes
        .strip_prefix(b"PKCX")
        .filter(|sig| !sig.is_empty() && bytes.len() as u64 <= LIMIT)
        .ok_or_else(denied)?;
    let parameters = CRYPT_VERIFY_MESSAGE_PARA {
        cbSize: size_of::<CRYPT_VERIFY_MESSAGE_PARA>() as u32,
        dwMsgAndCertEncodingType: (X509_ASN_ENCODING | PKCS_7_ASN_ENCODING).0,
        ..Default::default()
    };
    // SAFETY: The package PKCS#7 and parameters stay live. CryptoAPI verifies it and returns
    // an owned signer context that is released before returning.
    unsafe {
        if CryptGetMessageSignerCount(parameters.dwMsgAndCertEncodingType, signature) != 1 {
            return Err(denied());
        }
        let mut cert = std::ptr::null_mut();
        let mut decoded_len = 0;
        CryptVerifyMessageSignature(
            &parameters,
            0,
            signature,
            None,
            Some(&mut decoded_len),
            Some(&mut cert),
        )
        .map_err(super::identity::io_error)?;
        let actual = cert.as_ref().and_then(|cert| certificate_fingerprint(cert));
        let _ = CertFreeCertificateContext(Some(cert));
        if decoded_len == 0 || actual.as_deref() != Some(fingerprint) {
            return Err(denied());
        }
    }
    Ok(())
}

unsafe fn certificate_fingerprint(cert: &CERT_CONTEXT) -> Option<String> {
    if cert.pbCertEncoded.is_null() || cert.cbCertEncoded == 0 {
        return None;
    }
    // SAFETY: The context's encoded certificate is valid for its declared length.
    let encoded =
        unsafe { std::slice::from_raw_parts(cert.pbCertEncoded, cert.cbCertEncoded as usize) };
    Some(format!("{:x}", Sha256::digest(encoded)))
}
