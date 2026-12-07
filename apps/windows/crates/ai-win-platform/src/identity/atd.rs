use sha2::{Digest, Sha256};
use std::{
    ffi::OsStr,
    fs::{File, OpenOptions},
    io::{self, Read, Seek, SeekFrom},
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt},
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        },
        System::Com::CoTaskMemFree,
        UI::Shell::{KF_FLAG_DEFAULT, SHGetKnownFolderPath},
    },
    core::GUID,
};

use super::{HeldProcess, denied, dev_receipt, final_nt_name, hold_image, io_error, same_name};
use crate::authenticode::{AuthenticodePolicy, verify_file};

pub fn known_folder(id: &GUID) -> io::Result<PathBuf> {
    // SAFETY: The known-folder GUID is live; copy the CoTaskMem path before freeing it.
    unsafe {
        let ptr = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).map_err(io_error)?;
        if ptr.is_null() {
            return Err(denied());
        }
        let path = PathBuf::from(std::ffi::OsString::from_wide(ptr.as_wide()));
        CoTaskMemFree(Some(ptr.0.cast()));
        Ok(path)
    }
}

pub fn known_folder_nt_name(id: &GUID) -> io::Result<PathBuf> {
    let path = known_folder(id)?;
    let folder = OpenOptions::new()
        .read(true)
        .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(path)?;
    Ok(PathBuf::from(final_nt_name(&folder)?))
}

pub fn file_sha256_hex(mut file: &File) -> io::Result<String> {
    file.seek(SeekFrom::Start(0))?;
    let mut digest = Sha256::new();
    let mut buffer = [0; 65_536];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    let _ = file.seek(SeekFrom::Start(0));
    Ok(format!("{:x}", digest.finalize()))
}

pub fn verify_atd(peer: &HeldProcess, expected: &Path) -> io::Result<()> {
    let expected_file = hold_image(expected)?;
    if !same_name(&final_nt_name(&peer.file)?, &final_nt_name(&expected_file)?) {
        return Err(denied());
    }
    verify_atd_file(&peer.file, expected)?;
    peer.ensure_live()
}

pub fn verify_atd_file(file: &File, expected: &Path) -> io::Result<()> {
    if cfg!(debug_assertions) {
        let name = expected
            .file_name()
            .and_then(OsStr::to_str)
            .ok_or_else(denied)?;
        let hashes = dev_receipt::hashes(expected)?;
        let hash = hashes.get(name).ok_or_else(denied)?;
        if *hash != file_sha256_hex(file)? {
            return Err(denied());
        }
    } else {
        let pin = option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or_else(denied)?;
        let signer =
            verify_file(expected, file, AuthenticodePolicy::cache_only()).map_err(|_| denied())?;
        if pin.len() != 64 || !pin.eq_ignore_ascii_case(&signer.leaf_sha256_hex) {
            return Err(denied());
        }
    }
    Ok(())
}
