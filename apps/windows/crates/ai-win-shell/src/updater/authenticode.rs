mod certificate;
mod profile;

use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::Seek,
    mem::size_of,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
};
use windows::{
    Win32::{
        Foundation::{HANDLE, HWND},
        Security::{Cryptography::Catalog::*, WinTrust::*},
        Storage::FileSystem::{
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        },
    },
    core::{HSTRING, PCWSTR, w},
};

pub fn hold(path: &Path) -> Result<File, String> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .share_mode(FILE_SHARE_READ.0)
        .open(path)
        .map_err(|e| format!("Cannot open {path:?} for verification: {e}"))?;
    let info = file.metadata().map_err(|e| e.to_string())?;
    if !info.is_file() || info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        return Err(format!("Unexpected redirected file: {path:?}"));
    }
    Ok(file)
}

pub fn sha256(file: &mut File) -> Result<String, String> {
    file.rewind().map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    std::io::copy(file, &mut digest).map_err(|e| e.to_string())?;
    file.rewind().map_err(|e| e.to_string())?;
    Ok(format!("{:x}", digest.finalize()))
}

pub fn embedded(path: &Path, file: &File) -> Result<certificate::Signature, String> {
    let wide = HSTRING::from(path.as_os_str());
    let mut info = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(wide.as_ptr()),
        hFile: HANDLE(file.as_raw_handle()),
        ..Default::default()
    };
    verify(WTD_CHOICE_FILE, WINTRUST_DATA_0 { pFile: &mut info })
}

pub fn product(path: &Path, file: &File, expected: &str) -> Result<(), String> {
    let signer = embedded(path, file)?;
    signer.release_profile()?;
    if signer.leaf != expected {
        return Err(format!("Unexpected product signing leaf for {path:?}."));
    }
    Ok(())
}

/// The catalog and member stay locked against writes/deletion throughout WinVerifyTrust.
pub fn catalog_member(cat: &Path, path: &Path, member: &File) -> Result<String, String> {
    let _held = hold(cat)?;
    let mut context = CatalogContext(0);
    let handle = HANDLE(member.as_raw_handle());
    let mut hash = [0u8; 32];
    let mut size = hash.len() as u32;
    // SAFETY: The provider context, input handle and bounded SHA-256 output remain live.
    unsafe {
        CryptCATAdminAcquireContext2(&mut context.0, None, w!("SHA256"), None, None).and_then(
            |()| {
                CryptCATAdminCalcHashFromFileHandle2(
                    context.0,
                    handle,
                    &mut size,
                    Some(hash.as_mut_ptr()),
                    None,
                )
            },
        )
    }
    .map_err(|e| format!("Cannot calculate Windows catalog member hash: {e}"))?;
    if size != 32 {
        return Err("Expected a SHA-256 catalog member.".into());
    }
    let cat = HSTRING::from(cat.as_os_str());
    let path = HSTRING::from(path.as_os_str());
    let tag = HSTRING::from(hash.iter().map(|b| format!("{b:02X}")).collect::<String>());
    let mut info = WINTRUST_CATALOG_INFO {
        cbStruct: size_of::<WINTRUST_CATALOG_INFO>() as u32,
        pcwszCatalogFilePath: PCWSTR(cat.as_ptr()),
        pcwszMemberFilePath: PCWSTR(path.as_ptr()),
        pcwszMemberTag: PCWSTR(tag.as_ptr()),
        hMemberFile: handle,
        pbCalculatedFileHash: hash.as_mut_ptr(),
        cbCalculatedFileHash: size,
        hCatAdmin: context.0,
        ..Default::default()
    };
    let signer = verify(
        WTD_CHOICE_CATALOG,
        WINTRUST_DATA_0 {
            pCatalog: &mut info,
        },
    )?;
    signer.release_profile()?;
    Ok(signer.leaf)
}

struct CatalogContext(isize);
impl Drop for CatalogContext {
    fn drop(&mut self) {
        if self.0 != 0 {
            // SAFETY: This context was returned by AcquireContext2 and is released exactly once.
            let _ = unsafe { CryptCATAdminReleaseContext(self.0, 0) };
        }
    }
}

fn verify(
    choice: WINTRUST_DATA_UNION_CHOICE,
    input: WINTRUST_DATA_0,
) -> Result<certificate::Signature, String> {
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUnionChoice: choice,
        Anonymous: input,
        dwUIChoice: WTD_UI_NONE,
        dwStateAction: WTD_STATEACTION_VERIFY,
        fdwRevocationChecks: WTD_REVOKE_WHOLECHAIN,
        dwProvFlags: WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: The selected union member and its path/handle live across VERIFY, the inspection
    // of its borrowed provider chain, and CLOSE (also required on unsuccessful verification).
    unsafe {
        let status = WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast());
        let result = if status == 0 {
            certificate::read(data.hWVTStateData)
        } else {
            Err(format!(
                "WinVerifyTrust rejected the signature (0x{:08x}).",
                status as u32
            ))
        };
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast());
        result
    }
}
