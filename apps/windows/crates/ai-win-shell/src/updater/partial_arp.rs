use super::{
    arp_record::{self, Command, Record, Value},
    uninstall, uninstall_bootstrap,
};
use std::{fs, path::Path};
use windows::{
    Win32::{
        Foundation::FILETIME, Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
        System::Registry::*,
    },
    core::HSTRING,
};

struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        // SAFETY: The handle comes from opening the fixed HKCU key.
        let _ = unsafe { RegCloseKey(self.0) };
    }
}

impl Key {
    fn open(access: REG_SAM_FLAGS) -> Result<Self, String> {
        let mut key = HKEY::default();
        // SAFETY: The key name and handle output slot stay live for the call.
        unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                &HSTRING::from(uninstall::KEY),
                None,
                access,
                &mut key,
            )
        }
        .ok()
        .map_err(|e| e.to_string())?;
        Ok(Self(key))
    }

    fn value<'a>(
        &self,
        index: u32,
        bytes: &'a mut [u8],
    ) -> Result<(String, REG_VALUE_TYPE, &'a [u8]), String> {
        let mut name = [0; 32];
        let mut name_len = name.len() as u32;
        let mut byte_len = bytes.len() as u32;
        let mut kind = 0;
        // SAFETY: Both live buffers have corresponding lengths. Read the raw value so Windows
        // cannot expand strings or silently supply a missing UTF-16 terminator.
        unsafe {
            RegEnumValueW(
                self.0,
                index,
                Some(windows::core::PWSTR(name.as_mut_ptr())),
                &mut name_len,
                None,
                Some(&mut kind),
                Some(bytes.as_mut_ptr()),
                Some(&mut byte_len),
            )
        }
        .ok()
        .map_err(|e| e.to_string())?;
        let name = String::from_utf16(&name[..name_len as usize]).map_err(|e| e.to_string())?;
        Ok((name, REG_VALUE_TYPE(kind), &bytes[..byte_len as usize]))
    }
}

pub(super) fn key_state(key: HKEY) -> Result<(u32, u32, FILETIME), String> {
    let mut subkeys = 0;
    let mut count = 0;
    let mut modified = FILETIME::default();
    // SAFETY: The owned key is open and all requested outputs are live.
    unsafe {
        RegQueryInfoKeyW(
            key,
            None,
            None,
            None,
            Some(&mut subkeys),
            None,
            None,
            Some(&mut count),
            None,
            None,
            None,
            Some(&mut modified),
        )
    }
    .ok()
    .map_err(|e| e.to_string())?;
    Ok((subkeys, count, modified))
}

pub(super) fn read() -> Result<Record, String> {
    read_key(&Key::open(KEY_READ)?)
}

pub(super) fn unchanged(expected: &Record) -> Result<(), String> {
    if read()? != *expected {
        return Err("The uninstall registration changed during verification.".into());
    }
    Ok(())
}

fn read_key(key: &Key) -> Result<Record, String> {
    let initial = key_state(key.0)?;
    let (subkeys, count, _) = initial;
    if subkeys != 0 || count == 0 || count as usize > Record::CAPACITY {
        return Err("Unexpected values or subkeys in the uninstall registration.".into());
    }
    let mut record = Record::default();
    let mut buffer = vec![0u8; 65536];
    for index in 0..count {
        let (name, kind, bytes) = key.value(index, &mut buffer)?;
        let value = match kind {
            REG_DWORD => Value::Dword(u32::from_le_bytes(
                bytes.try_into().map_err(|_| "Invalid uninstall DWORD.")?,
            )),
            REG_SZ => {
                let (pairs, tail) = bytes.as_chunks::<2>();
                let mut wide: Vec<_> = pairs.iter().copied().map(u16::from_le_bytes).collect();
                if !tail.is_empty() || wide.pop() != Some(0) || wide.contains(&0) {
                    return Err("Invalid uninstall registration text.".into());
                }
                Value::Text(String::from_utf16(&wide).map_err(|e| e.to_string())?)
            }
            _ => return Err(format!("Unexpected registry type for {name:?}.")),
        };
        record.insert(name, value)?;
    }
    if record.text("DisplayIcon").is_none() || key_state(key.0)? != initial {
        return Err("The uninstall registration lacks a stable installer icon.".into());
    }
    Ok(record)
}

// Bind each transition to the existing key. Never recreate it if another installer removes it.
pub(super) fn write_command(record: &mut Record, quiet: bool, value: String) -> Result<(), String> {
    let name = if quiet {
        "QuietUninstallString"
    } else {
        "UninstallString"
    };
    let key = Key::open(KEY_READ | KEY_SET_VALUE)?;
    if read_key(&key)? != *record {
        return Err("The uninstall registration changed before conversion.".into());
    }
    let bytes: Vec<_> = value
        .encode_utf16()
        .chain(Some(0))
        .flat_map(u16::to_le_bytes)
        .collect();
    // SAFETY: The key was opened and read above. The UTF-16 value includes the final NUL.
    unsafe { RegSetValueExW(key.0, &HSTRING::from(name), None, REG_SZ, Some(&bytes)) }
        .ok()
        .map_err(|e| e.to_string())?;
    record.set_command(name, value);
    if read_key(&key)? != *record {
        return Err("Could not confirm the uninstall command conversion.".into());
    }
    Ok(())
}

// A partial key is admitted only after the caller verifies the signed same-version
// Setup and the entire first-install payload. Full keys are rooted in the installed
// executables, so an incoming Setup can upgrade a different version or signing leaf.
pub(super) fn verify(
    record: &Record,
    root: &Path,
    manifest: &velopack::bundle::Manifest,
    installed_leaf: Option<&str>,
) -> Result<[Option<Command>; 2], String> {
    if !manifest
        .main_exe
        .eq_ignore_ascii_case("atd-install-integration.exe")
    {
        return Err("Unexpected installer entry point.".into());
    }
    let plain = root
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .ok_or("Missing local install root.")?;
    let roots = [root, Path::new(plain)];
    let command = |name, quiet| -> Result<Option<Command>, String> {
        let Some(value) = record.text(name) else {
            return Ok(None);
        };
        for form in roots {
            let flag = if quiet { " --silent" } else { "" };
            let raw = format!(
                "\"{}\" --uninstall{flag}",
                form.join("Update.exe").display()
            );
            if value.eq_ignore_ascii_case(&raw) {
                return Ok(Some(Command::Sdk));
            }
            if let Some(pin) = installed_leaf
                && value == uninstall_bootstrap::for_leaf(&form.join("current"), quiet, pin)?
            {
                return Ok(Some(Command::Bootstrap));
            }
        }
        Err(format!(
            "The uninstall command {name:?} belongs to another installation."
        ))
    };
    let normal = command("UninstallString", false)?;
    let quiet = command("QuietUninstallString", true)?;
    arp_record::check_commands(record.complete(), normal, quiet)?;
    let location_matches = record.text("InstallLocation").is_none_or(|s| {
        roots
            .iter()
            .any(|p| s.eq_ignore_ascii_case(&p.display().to_string()))
    });
    let icon_matches = record.text("DisplayIcon").is_some_and(|s| {
        roots.iter().any(|p| {
            s.eq_ignore_ascii_case(
                &p.join("current")
                    .join(&manifest.main_exe)
                    .display()
                    .to_string(),
            )
        })
    });
    if !location_matches || !icon_matches {
        return Err("Foreign uninstall location or icon.".into());
    }
    let v = &manifest.version;
    record.verify_metadata(
        &manifest.title,
        &manifest.authors,
        &format!("{}.{}.{}", v.major, v.minor, v.patch),
        || {
            // A completed uninstall bootstrap preserves the SDK's original estimate even when
            // only its authenticated retry files are left following an interrupted removal.
            if quiet == Some(Command::Bootstrap) {
                Ok(None)
            } else {
                Ok(Some(
                    u32::try_from(folder_size(&root.join("current"))? / 1024).unwrap_or(u32::MAX),
                ))
            }
        },
    )?;
    Ok([normal, quiet])
}

fn folder_size(path: &Path) -> Result<u64, String> {
    use std::os::windows::fs::MetadataExt;
    let mut total = 0u64;
    for entry in fs::read_dir(path).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let metadata = entry.metadata().map_err(|e| e.to_string())?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(
                "Redirected object in the interrupted uninstall registration target.".into(),
            );
        }
        let size = if metadata.is_dir() {
            folder_size(&entry.path())?
        } else {
            metadata.len()
        };
        total = total.saturating_add(size);
    }
    Ok(total)
}
