mod signature;

use std::{
    ffi::OsString,
    mem::size_of,
    os::windows::ffi::OsStringExt,
    path::{Component, Path, Prefix},
};
use windows::{
    Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, WIN32_ERROR},
        Storage::{
            FileSystem::GetDriveTypeW,
            Packaging::Appx::{
                GetCurrentApplicationUserModelId, GetCurrentPackageFamilyName, GetCurrentPackageId,
                GetCurrentPackagePath2, PACKAGE_ID, PackagePathType_EffectiveExternal,
            },
        },
    },
    core::{GUID, HSTRING, PWSTR},
};

// The trusted installer declares this class against the shell's executable. The shell only
// registers a transient factory in its process, never an HKCU class or a Start menu shortcut.
const FIXED_DRIVE: u32 = 3;
const RELEASE: GUID = GUID::from_u128(0xfeb6a73f_7947_4097_be7f_4733d934ac88);

pub(super) struct Identity {
    pub aumid: String,
    pub class: GUID,
}

impl Identity {
    pub(super) fn acquire() -> Option<Self> {
        if cfg!(debug_assertions) {
            return None;
        }
        let (name, publisher, app, signer) = (
            option_env!("ATD_WINDOWS_PACKAGE_NAME")?,
            option_env!("ATD_WINDOWS_PACKAGE_PUBLISHER")?,
            option_env!("ATD_WINDOWS_APPLICATION_ID")?,
            signature::pin(option_env!("ATD_WINDOWS_TOAST_SIGNER_SHA256")?)?,
        );
        if [name, publisher, app].iter().any(|field| field.is_empty()) {
            return None;
        }
        let identity = process_package()?;
        if identity.0 != name || identity.1 != publisher {
            return None;
        }

        let family = read_string(128, |length, out| {
            // SAFETY: The API sizes a null buffer and then writes into the supplied live buffer.
            unsafe { GetCurrentPackageFamilyName(length, out) }
        })?;
        let aumid = read_string(129, |length, out| {
            // SAFETY: The API sizes a null buffer and then writes into the supplied live buffer.
            unsafe { GetCurrentApplicationUserModelId(length, out) }
        })?;
        let aumid = String::from_utf16(&aumid).ok()?;
        let family = String::from_utf16(&family).ok()?;
        if aumid != format!("{family}!{app}") {
            return None;
        }

        let package_path = read_string(32768, |length, out| {
            // SAFETY: Query Windows for the installed process's registered external content directory.
            unsafe { GetCurrentPackagePath2(PackagePathType_EffectiveExternal, length, out) }
        })?;
        let exe = std::env::current_exe().ok()?;
        let win_path = OsString::from_wide(&package_path);
        let image = verify_path(Path::new(&win_path), &exe)?;
        signature::matches(&image, &signer).then_some(Self {
            aumid,
            class: RELEASE,
        })
    }
}

fn verify_path(root: &Path, running_image: &Path) -> Option<std::path::PathBuf> {
    if !installed_drive(root) || !installed_drive(running_image) {
        return None;
    }
    let root = root.canonicalize().ok()?;
    let expected = root.join("Atd.exe");
    let canonical = expected.canonicalize().ok()?;
    if !installed_drive(&canonical) {
        return None;
    }
    // A junction or symlink named Atd.exe must not authorize a different managed image.
    if canonical != expected || running_image.canonicalize().ok()? != canonical {
        return None;
    }
    Some(canonical)
}

fn installed_drive(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let disk = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) if path.is_absolute() => letter,
        _ => return false,
    };
    let root = HSTRING::from(format!("{}:\\", char::from(disk)));
    // SAFETY: This query receives a NUL-terminated local drive-root string. The fixed drive
    // type is 3 (DRIVE_FIXED); UNC roots, mappings to remote shares, and removable media fail.
    unsafe { GetDriveTypeW(&root) == FIXED_DRIVE }
}

fn process_package() -> Option<(String, String)> {
    let mut length = 0;
    // SAFETY: An empty buffer asks only for the required size of the process package ID.
    let status = unsafe { GetCurrentPackageId(&mut length, None) };
    if status != ERROR_INSUFFICIENT_BUFFER
        || !(size_of::<PACKAGE_ID>()..=16384).contains(&(length as usize))
    {
        return None;
    }
    // PACKAGE_ID may be packed. Use aligned storage for Windows and copy its pointer fields.
    let mut buffer = vec![0u64; (length as usize).div_ceil(size_of::<u64>())];
    let original = length;
    let start = buffer.as_mut_ptr().cast::<u8>();
    // SAFETY: The allocation covers the requested byte count and lives through every pointer read.
    unsafe {
        GetCurrentPackageId(&mut length, Some(start)).ok().ok()?;
        if length > original || (length as usize) < size_of::<PACKAGE_ID>() {
            return None;
        }
        let id = std::ptr::read_unaligned(start.cast::<PACKAGE_ID>());
        let bytes = std::slice::from_raw_parts(start, length as usize);
        Some((
            package_field(bytes, id.name)?,
            package_field(bytes, id.publisher)?,
        ))
    }
}

fn package_field(bytes: &[u8], pointer: PWSTR) -> Option<String> {
    let offset = pointer.as_ptr().addr().checked_sub(bytes.as_ptr().addr())?;
    if offset < size_of::<PACKAGE_ID>() || offset % 2 != 0 {
        return None;
    }
    let (encoded, _) = bytes.get(offset..)?.as_chunks::<2>();
    let terminator = encoded.iter().position(|pair| *pair == [0, 0])?;
    let chars: Vec<_> = encoded[..terminator]
        .iter()
        .copied()
        .map(u16::from_le_bytes)
        .collect();
    String::from_utf16(&chars).ok()
}

fn read_string(
    max: u32,
    query: impl Fn(&mut u32, Option<PWSTR>) -> WIN32_ERROR,
) -> Option<Vec<u16>> {
    let mut length = 0;
    if query(&mut length, None) != ERROR_INSUFFICIENT_BUFFER || !(2..=max).contains(&length) {
        return None;
    }
    let mut data = vec![0; length as usize];
    query(&mut length, Some(PWSTR(data.as_mut_ptr())))
        .ok()
        .ok()?;
    let bytes = data.get(..length as usize)?;
    if length < 2 || *bytes.last()? != 0 || bytes[..bytes.len() - 1].contains(&0) {
        return None;
    }
    data.truncate(bytes.len() - 1);
    Some(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_exact_managed_path_regardless_of_executable_basename() {
        let managed = tempfile::tempdir().unwrap();
        let loose = tempfile::tempdir().unwrap();
        let installed = managed.path().join("Atd.exe");
        let foreign = loose.path().join("Atd.exe");
        let developer = managed.path().join("atd-shell.exe");
        for path in [&installed, &foreign, &developer] {
            std::fs::write(path, "synthetic fixture").unwrap();
        }
        assert!(verify_path(managed.path(), &installed).is_some());
        assert!(verify_path(managed.path(), &foreign).is_none());
        assert!(verify_path(managed.path(), &developer).is_none());
        assert!(verify_path(managed.path(), Path::new("Atd.exe")).is_none());
        assert!(!installed_drive(Path::new(
            r"\\fixture.invalid\share\Atd.exe"
        )));
    }
}
