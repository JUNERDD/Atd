use sha2::{Digest, Sha256};
use std::ffi::CStr;
use windows::Win32::{
    Foundation::HANDLE,
    Security::{Cryptography::*, WinTrust::*},
};

#[derive(Debug)]
pub struct Signature {
    pub leaf: String,
    pub subject: String,
    root: String,
    usages: Vec<String>,
}

impl Signature {
    pub fn release_profile(&self) -> Result<(), String> {
        let oid =
            option_env!("ATD_WINDOWS_SIGNING_PROFILE_EKU").ok_or("Missing signing profile EKU.")?;
        if !super::profile::unique_public(oid)
            || !self.usages.iter().any(|v| v == "1.3.6.1.4.1.311.97.1.0")
            || !self.usages.iter().any(|v| v == oid)
            || !self.usages.iter().any(|v| v == "1.3.6.1.5.5.7.3.3")
            || Some(self.root.as_str()) != option_env!("ATD_WINDOWS_SIGNING_ROOT_SHA256")
            || Some(self.subject.as_str()) != option_env!("ATD_WINDOWS_PACKAGE_PUBLISHER")
        {
            return Err("The verified signer does not match the approved release subject, profile EKU and root.".into());
        }
        Ok(())
    }
}

pub(super) unsafe fn read(state: HANDLE) -> Result<Signature, String> {
    // SAFETY: Caller supplies the successful live WinTrust verification state. All borrowed
    // pointers are checked before use and copied before the caller closes that state.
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
                .ok_or("Missing signing certificate.")
        };
        let leaf = certificate(0)?;
        let root = certificate(signer.csCertChain - 1)?;
        let hash = |cert: &CERT_CONTEXT| {
            if cert.pbCertEncoded.is_null() || !(1..=65536).contains(&cert.cbCertEncoded) {
                return Err("Invalid signing certificate DER.");
            }
            let der = std::slice::from_raw_parts(cert.pbCertEncoded, cert.cbCertEncoded as usize);
            Ok(format!("{:x}", Sha256::digest(der)))
        };
        let info = leaf
            .pCertInfo
            .as_ref()
            .ok_or("Missing signing certificate subject.")?;
        let flags = CERT_STRING_TYPE(CERT_X500_NAME_STR.0 | CERT_NAME_STR_REVERSE_FLAG);
        let mut subject = vec![0; 8192];
        let size = CertNameToStrW(X509_ASN_ENCODING, &info.Subject, flags, None);
        if !(2..=8192).contains(&size)
            || CertNameToStrW(X509_ASN_ENCODING, &info.Subject, flags, Some(&mut subject)) != size
        {
            return Err("Invalid signing subject.".into());
        }
        let subject =
            String::from_utf16(&subject[..size as usize - 1]).map_err(|e| e.to_string())?;
        let mut size = 0;
        let flags = CERT_FIND_EXT_ONLY_ENHKEY_USAGE_FLAG.0;
        CertGetEnhancedKeyUsage(leaf, flags, None, &mut size).map_err(|e| e.to_string())?;
        if !(size_of::<CTL_USAGE>()..=65536).contains(&(size as usize)) {
            return Err("Invalid signer EKUs.".into());
        }
        let mut buf = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
        let usage = buf.as_mut_ptr().cast::<CTL_USAGE>();
        CertGetEnhancedKeyUsage(leaf, flags, Some(usage), &mut size).map_err(|e| e.to_string())?;
        if (*usage).rgpszUsageIdentifier.is_null()
            || !(1..=128).contains(&(*usage).cUsageIdentifier)
        {
            return Err("Missing signer EKUs.".into());
        }
        let mut usages = Vec::new();
        for oid in std::slice::from_raw_parts(
            (*usage).rgpszUsageIdentifier,
            (*usage).cUsageIdentifier as usize,
        ) {
            if oid.is_null() {
                return Err("Empty signer EKU.".into());
            }
            usages.push(
                CStr::from_ptr(oid.as_ptr().cast())
                    .to_str()
                    .map_err(|e| e.to_string())?
                    .to_owned(),
            );
        }
        Ok(Signature {
            leaf: hash(leaf)?,
            root: hash(root)?,
            subject,
            usages,
        })
    }
}
