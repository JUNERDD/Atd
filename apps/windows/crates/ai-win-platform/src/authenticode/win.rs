use sha2::{Digest, Sha256};
use std::{
    ffi::CStr,
    fs::File,
    io::{self, Read},
    mem::size_of,
    os::windows::io::AsRawHandle,
    path::Path,
};
use windows::{
    Win32::{
        Foundation::{HANDLE, HWND},
        Security::{
            Cryptography::{Catalog::*, *},
            WinTrust::*,
        },
    },
    core::{HSTRING, PCWSTR, w},
};

use super::{
    AuthenticodePolicy, CatalogSource, LifetimeSigning, RevocationMode, VerifiedSignature,
};
use crate::identity::{denied, hold_regular_file, io_error};

/// Verifies `file` (located at `path`) under `policy` and extracts its leaf/chain/EKU metadata.
pub fn verify_file(
    path: &Path,
    file: &File,
    policy: AuthenticodePolicy<'_>,
) -> Result<VerifiedSignature, String> {
    let handle = HANDLE(file.as_raw_handle());
    match policy.catalog {
        CatalogSource::None => {
            let wide = HSTRING::from(path.as_os_str());
            let mut info = WINTRUST_FILE_INFO {
                cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
                pcwszFilePath: PCWSTR(wide.as_ptr()),
                hFile: handle,
                ..Default::default()
            };
            run_wintrust(
                WTD_CHOICE_FILE,
                WINTRUST_DATA_0 { pFile: &mut info },
                policy,
            )
        }
        CatalogSource::Detached { catalog_path } => {
            let _held = hold_regular_file(catalog_path)
                .map_err(|e| format!("Cannot lock catalog {catalog_path:?}: {e}"))?;
            let mut context = CatalogContext(0);
            let mut hash = [0u8; 32];
            let mut size = hash.len() as u32;
            // SAFETY: The catalog admin context, open member handle, and 32-byte hash buffer remain live.
            unsafe {
                CryptCATAdminAcquireContext2(&mut context.0, None, w!("SHA256"), None, None)
                    .and_then(|()| {
                        CryptCATAdminCalcHashFromFileHandle2(
                            context.0,
                            handle,
                            &mut size,
                            Some(hash.as_mut_ptr()),
                            None,
                        )
                    })
            }
            .map_err(|e| format!("Cannot calculate Windows catalog member hash: {e}"))?;
            if size != 32 {
                return Err("Expected a SHA-256 catalog member.".into());
            }
            let cat = HSTRING::from(catalog_path.as_os_str());
            let member = HSTRING::from(path.as_os_str());
            let tag = HSTRING::from(hash.iter().map(|b| format!("{b:02X}")).collect::<String>());
            let mut info = WINTRUST_CATALOG_INFO {
                cbStruct: size_of::<WINTRUST_CATALOG_INFO>() as u32,
                pcwszCatalogFilePath: PCWSTR(cat.as_ptr()),
                pcwszMemberFilePath: PCWSTR(member.as_ptr()),
                pcwszMemberTag: PCWSTR(tag.as_ptr()),
                hMemberFile: handle,
                pbCalculatedFileHash: hash.as_mut_ptr(),
                cbCalculatedFileHash: size,
                hCatAdmin: context.0,
                ..Default::default()
            };
            run_wintrust(
                WTD_CHOICE_CATALOG,
                WINTRUST_DATA_0 {
                    pCatalog: &mut info,
                },
                policy,
            )
        }
    }
}

/// Verifies `file` with `AuthenticodePolicy::cache_only()` and matches its leaf SHA-256 against `expected`.
pub fn verify_file_leaf_pin(file: &File, path: &Path, expected: &[u8; 32]) -> bool {
    verify_file(path, file, AuthenticodePolicy::cache_only())
        .is_ok_and(|sig| sig.leaf_sha256 == *expected)
}

/// Opens `path` read-only and verifies its leaf SHA-256 pin under `AuthenticodePolicy::cache_only()`.
pub fn verify_path_leaf_pin(path: &Path, expected: &[u8; 32]) -> bool {
    crate::identity::hold_image(path).is_ok_and(|file| verify_file_leaf_pin(&file, path, expected))
}

/// Verifies `file` has a valid Authenticode signature under `AuthenticodePolicy::cache_only()`.
pub fn verify_signed_file(file: &File, path: &Path) -> bool {
    verify_file(path, file, AuthenticodePolicy::cache_only()).is_ok()
}

/// Verifies a PKCX-prefixed `AppxSignature.p7x` detached PKCS#7 signature against `expected_leaf_hex`.
pub fn verify_appx_p7x_leaf(file: &File, expected_leaf_hex: &str) -> io::Result<()> {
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
    // SAFETY: The PKCS#7 slice and parameters stay live; the returned CERT_CONTEXT is freed before return.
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
        .map_err(io_error)?;
        let actual = cert
            .as_ref()
            .and_then(|c| cert_sha256(c).ok().map(|(_, hex)| hex));
        let _ = CertFreeCertificateContext(Some(cert));
        if decoded_len == 0
            || !actual
                .as_deref()
                .is_some_and(|hex| hex.eq_ignore_ascii_case(expected_leaf_hex))
        {
            return Err(denied());
        }
    }
    Ok(())
}

struct CatalogContext(isize);
impl Drop for CatalogContext {
    fn drop(&mut self) {
        if self.0 != 0 {
            // SAFETY: Context was returned by CryptCATAdminAcquireContext2 and is released once.
            let _ = unsafe { CryptCATAdminReleaseContext(self.0, 0) };
        }
    }
}

fn run_wintrust(
    choice: WINTRUST_DATA_UNION_CHOICE,
    input: WINTRUST_DATA_0,
    policy: AuthenticodePolicy<'_>,
) -> Result<VerifiedSignature, String> {
    let (revocation, mut flags) = match policy.revocation {
        RevocationMode::CacheOnly => (
            WTD_REVOKE_NONE,
            WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_DISABLE_MD2_MD4,
        ),
        RevocationMode::Online => (
            WTD_REVOKE_WHOLECHAIN,
            WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT,
        ),
    };
    if policy.lifetime_signing == LifetimeSigning::Enforce {
        flags |= WTD_LIFETIME_SIGNING_FLAG;
    }
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUnionChoice: choice,
        Anonymous: input,
        dwUIChoice: WTD_UI_NONE,
        dwStateAction: WTD_STATEACTION_VERIFY,
        fdwRevocationChecks: revocation,
        dwProvFlags: flags,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: The union member and its path/handle live across VERIFY, chain inspection, and CLOSE.
    unsafe {
        let status = WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast());
        let result = if status == 0 {
            read_chain(data.hWVTStateData)
        } else {
            Err(format!(
                "WinVerifyTrust rejected the signature (0x{:08x}).",
                status as u32
            ))
        };
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        let _ = WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast());
        result
    }
}

// SAFETY: Caller must pass an active WinVerifyTrust state handle before WTD_STATEACTION_CLOSE.
unsafe fn read_chain(state: HANDLE) -> Result<VerifiedSignature, String> {
    // SAFETY: Caller supplies a live WinVerifyTrust state prior to WTD_STATEACTION_CLOSE; all
    // borrowed pointers are null/bounds checked and copied into owned data before returning.
    unsafe {
        let provider = WTHelperProvDataFromStateData(state);
        if provider.is_null() {
            return Err("Missing signature provider.".into());
        }
        let signer_ptr = WTHelperGetProvSignerFromChain(provider, 0, false, 0);
        let signer = signer_ptr.as_ref().ok_or("Missing Authenticode signer.")?;
        if !(1..=32).contains(&signer.csCertChain) {
            return Err("Invalid signing chain.".into());
        }
        let certificate = |i| {
            WTHelperGetProvCertFromChain(signer_ptr, i)
                .as_ref()
                .and_then(|c| c.pCert.as_ref())
                .ok_or_else(|| "Missing signing certificate.".to_owned())
        };
        let leaf = certificate(0)?;
        let root = certificate(signer.csCertChain - 1)?;
        let (leaf_sha256, leaf_sha256_hex) = cert_sha256(leaf)?;
        let (_, root_sha256_hex) = cert_sha256(root)?;
        let info = leaf
            .pCertInfo
            .as_ref()
            .ok_or("Missing signing certificate subject.")?;
        let flags = CERT_STRING_TYPE(CERT_X500_NAME_STR.0 | CERT_NAME_STR_REVERSE_FLAG);
        let mut subject = vec![0u16; 8192];
        let size = CertNameToStrW(X509_ASN_ENCODING, &info.Subject, flags, None);
        if !(1..=8192).contains(&size)
            || CertNameToStrW(X509_ASN_ENCODING, &info.Subject, flags, Some(&mut subject)) != size
        {
            return Err("Invalid signing subject.".into());
        }
        let subject_x500 =
            String::from_utf16(&subject[..size as usize - 1]).map_err(|e| e.to_string())?;
        let oid = szOID_ORGANIZATION_NAME;
        let mut org_buf = [0u16; 256];
        let org_len = CertGetNameStringW(
            leaf,
            CERT_NAME_ATTR_TYPE,
            0,
            Some(oid.as_ptr().cast()),
            Some(&mut org_buf),
        ) as usize;
        let organization = if (2..=org_buf.len()).contains(&org_len) && org_buf[org_len - 1] == 0 {
            String::from_utf16(&org_buf[..org_len - 1]).map_err(|e| e.to_string())?
        } else {
            String::new()
        };
        let ekus = read_leaf_ekus(leaf)?;
        Ok(VerifiedSignature {
            leaf_sha256,
            leaf_sha256_hex,
            root_sha256_hex,
            subject_x500,
            organization,
            ekus,
        })
    }
}

// SAFETY: Caller must pass a live CERT_CONTEXT owned by the active WinVerifyTrust state.
unsafe fn cert_sha256(cert: &CERT_CONTEXT) -> Result<([u8; 32], String), String> {
    if cert.pbCertEncoded.is_null() || !(1..=65_536).contains(&cert.cbCertEncoded) {
        return Err("Invalid signing certificate DER.".into());
    }
    // SAFETY: pbCertEncoded is non-null and bounded to cbCertEncoded bytes in the live context.
    let der =
        unsafe { std::slice::from_raw_parts(cert.pbCertEncoded, cert.cbCertEncoded as usize) };
    let digest: [u8; 32] = Sha256::digest(der).into();
    let hex = digest.iter().map(|b| format!("{b:02x}")).collect();
    Ok((digest, hex))
}

// SAFETY: Caller must pass a live CERT_CONTEXT owned by the active WinVerifyTrust state.
unsafe fn read_leaf_ekus(leaf: &CERT_CONTEXT) -> Result<Vec<String>, String> {
    // SAFETY: Queries extension-only EKUs on a live CERT_CONTEXT using a two-call size probe.
    unsafe {
        let mut size = 0;
        let flags = CERT_FIND_EXT_ONLY_ENHKEY_USAGE_FLAG.0;
        if CertGetEnhancedKeyUsage(leaf, flags, None, &mut size).is_err()
            || size < size_of::<CTL_USAGE>() as u32
        {
            return Ok(Vec::new());
        }
        if size > 65_536 {
            return Err("Invalid signer EKUs.".into());
        }
        let mut buf = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
        let usage = buf.as_mut_ptr().cast::<CTL_USAGE>();
        CertGetEnhancedKeyUsage(leaf, flags, Some(usage), &mut size).map_err(|e| e.to_string())?;
        let count = (*usage).cUsageIdentifier as usize;
        if count == 0 {
            return Ok(Vec::new());
        }
        if (*usage).rgpszUsageIdentifier.is_null() || count > 128 {
            return Err("Invalid signer EKU list.".into());
        }
        let mut ekus = Vec::with_capacity(count);
        for oid in std::slice::from_raw_parts((*usage).rgpszUsageIdentifier, count) {
            if oid.is_null() {
                return Err("Empty signer EKU.".into());
            }
            ekus.push(
                CStr::from_ptr(oid.as_ptr().cast())
                    .to_str()
                    .map_err(|e| e.to_string())?
                    .to_owned(),
            );
        }
        Ok(ekus)
    }
}
