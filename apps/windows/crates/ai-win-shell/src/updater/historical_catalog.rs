use super::{authenticode, policy::Trust};
use std::{collections::BTreeSet, fs::File, path::Path};
use windows::{
    Win32::{Foundation::HANDLE, Security::Cryptography::Catalog::*},
    core::HSTRING,
};

/// A release before per-PE catalog entries contained precisely the archived package digests
/// and its trust.json. An additional or unexpected entry cannot be downgraded to that format.
pub(super) fn legacy(path: &Path, held_trust: &mut File, trust: &Trust) -> Result<bool, String> {
    let mut expected: BTreeSet<_> = trust.packages.values().flatten().cloned().collect();
    expected.insert(authenticode::sha256(held_trust)?);
    // SAFETY: The caller holds a verified catalog against replacement; close only its native
    // catalog context, keeping that file and the trust sidecar locked throughout enumeration.
    let raw = unsafe {
        CryptCATOpen(
            &HSTRING::from(path.as_os_str()),
            CRYPTCAT_OPEN_EXISTING,
            0,
            CRYPTCAT_VERSION_2,
            0,
        )
    };
    if raw.is_invalid() {
        return Err("Could not inspect the signed release catalog.".into());
    }
    let catalog = Catalog(raw);
    let mut seen = BTreeSet::new();
    let mut member = std::ptr::null_mut();
    loop {
        // SAFETY: Enumeration starts at null; only pointers from the same live context are reused.
        member = unsafe { CryptCATEnumerateMember(catalog.0, member) };
        if member.is_null() {
            break;
        }
        // SAFETY: The SIP returns its owned, nul-terminated reference tag for this member.
        let tag = unsafe {
            let ptr = (*member).pwszReferenceTag;
            if ptr.is_null() {
                return Err("Invalid catalog member tag.".into());
            }
            ptr.to_string().map_err(|e| e.to_string())?
        }
        .to_ascii_lowercase();
        if !expected.contains(&tag) || !seen.insert(tag) {
            return Ok(false);
        }
    }
    Ok(seen == expected && !seen.is_empty())
}
struct Catalog(HANDLE);
impl Drop for Catalog {
    fn drop(&mut self) {
        // SAFETY: This handle was returned by CryptCATOpen and has not been closed.
        unsafe {
            let _ = CryptCATClose(self.0);
        }
    }
}
