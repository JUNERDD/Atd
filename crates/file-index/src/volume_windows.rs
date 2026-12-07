//! Windows volume classification and persisted volume identity.

use std::os::windows::ffi::OsStrExt;
use std::path::{Component, Path, Prefix};
use std::ptr::null_mut;

use windows_sys::Win32::Storage::FileSystem::{
    GetDriveTypeW, GetVolumeInformationW, GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
};
use windows_sys::Win32::System::WindowsProgramming::{
    DRIVE_CDROM, DRIVE_FIXED, DRIVE_REMOTE, DRIVE_REMOVABLE,
};

use super::VolumeKind;

pub(crate) fn classify(path: &Path) -> VolumeKind {
    let Ok(path) = path.canonicalize() else {
        return VolumeKind::Unknown;
    };
    if let Some(Component::Prefix(prefix)) = path.components().next()
        && matches!(prefix.kind(), Prefix::UNC(..) | Prefix::VerbatimUNC(..))
    {
        // SMB shares do not expose the local volume management APIs.
        return VolumeKind::Network;
    }
    let Some(mount) = mount_point(&path) else {
        return VolumeKind::Unknown;
    };
    // SAFETY: mount is a live NUL-terminated UTF-16 string.
    match unsafe { GetDriveTypeW(mount.as_ptr()) } {
        DRIVE_FIXED => VolumeKind::Local,
        DRIVE_REMOTE => VolumeKind::Network,
        DRIVE_REMOVABLE | DRIVE_CDROM => VolumeKind::External,
        _ => VolumeKind::Unknown,
    }
}

/// The volume GUID distinguishes drives and survives drive-letter changes. The serial number
/// distinguishes reformats, and the filesystem name identifies how the volume is formatted.
pub(crate) fn volume_uuid(path: &Path) -> Option<String> {
    let path = path.canonicalize().ok()?;
    let mount = mount_point(&path)?;
    let mut guid = [0; 64];
    let mut filesystem = [0; 261];
    let mut serial = 0;
    // SAFETY: mount is NUL-terminated and the output arrays and serial pointer are writable.
    let (guid_ok, info_ok) = unsafe {
        (
            GetVolumeNameForVolumeMountPointW(mount.as_ptr(), guid.as_mut_ptr(), guid.len() as u32),
            GetVolumeInformationW(
                mount.as_ptr(),
                null_mut(),
                0,
                &mut serial,
                null_mut(),
                null_mut(),
                filesystem.as_mut_ptr(),
                filesystem.len() as u32,
            ),
        )
    };
    if guid_ok == 0 || info_ok == 0 {
        return None;
    }
    let guid = decode(&guid)?.to_ascii_lowercase();
    let filesystem = decode(&filesystem)?.to_ascii_lowercase();
    Some(format!("{guid}:{serial:08x}:{filesystem}"))
}

fn mount_point(path: &Path) -> Option<Vec<u16>> {
    // The caller supplies the canonical, extended-length spelling and proves the path exists.
    let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut mount = vec![0; 32_768];
    // SAFETY: path is NUL-terminated, and mount is a distinct, live writable output buffer.
    let ok = unsafe { GetVolumePathNameW(path.as_ptr(), mount.as_mut_ptr(), mount.len() as u32) };
    if ok == 0 {
        return None;
    }
    mount.truncate(mount.iter().position(|unit| *unit == 0)? + 1);
    Some(mount)
}

fn decode(buffer: &[u16]) -> Option<String> {
    String::from_utf16(&buffer[..buffer.iter().position(|unit| *unit == 0)?]).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_volume_has_the_same_identity_at_different_paths() {
        let temp = tempfile::tempdir().unwrap();
        let nested = temp.path().join("nested");
        std::fs::create_dir(&nested).unwrap();
        let identity = volume_uuid(temp.path()).expect("local volume GUID, serial and filesystem");
        assert!(identity.starts_with(r"\\?\volume{"));
        assert_eq!(volume_uuid(&nested), Some(identity));
        assert_eq!(volume_uuid(&nested.join("missing")), None);
    }
}
