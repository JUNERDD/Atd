use super::uninstall;
use std::{fs, path::Path};
use windows::{
    Win32::{
        Foundation::FILETIME, Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
        System::Registry::*,
    },
    core::HSTRING,
};

const MAX_VALUES: u32 = 12;

struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        // SAFETY: The handle comes from the read-only open of the fixed HKCU key.
        let _ = unsafe { RegCloseKey(self.0) };
    }
}

impl Key {
    fn open() -> Result<Self, String> {
        let mut key = HKEY::default();
        // SAFETY: The key name and handle output slot stay live for the call.
        unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                &HSTRING::from(uninstall::KEY),
                None,
                KEY_READ,
                &mut key,
            )
        }
        .ok()
        .map_err(|e| e.to_string())?;
        Ok(Self(key))
    }

    fn state(&self) -> Result<(u32, u32, FILETIME), String> {
        let mut subkeys = 0;
        let mut count = 0;
        let mut modified = FILETIME::default();
        // SAFETY: The owned key is open and all requested outputs are live.
        unsafe {
            RegQueryInfoKeyW(
                self.0,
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

// The caller has matched the complete installed layout with the exact signed Setup.
// Velopack 1.2.161 writes DisplayIcon first and InstallLocation fifth. The icon is
// therefore required, and every other value that survived must agree with that source.
pub(super) fn verify(root: &Path, manifest: &velopack::bundle::Manifest) -> Result<(), String> {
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
    let key = Key::open()?;
    let initial = key.state()?;
    let (subkeys, count, _) = initial;
    if subkeys != 0 || count == 0 || count > MAX_VALUES {
        return Err(
            "Unexpected values or subkeys in the interrupted uninstall registration.".into(),
        );
    }
    let mut icon = false;
    let mut bytes = vec![0u8; 65536];
    for index in 0..count {
        let (name, kind, value) = key.value(index, &mut bytes)?;
        if !matches_value(&name, kind, value, [root, Path::new(plain)], manifest)? {
            return Err(format!(
                "Foreign value {name:?} in the interrupted uninstall registration."
            ));
        }
        icon |= name == "DisplayIcon";
    }
    if !icon || key.state()? != initial {
        return Err("The interrupted uninstall registration lacks a stable installer icon.".into());
    }
    Ok(())
}

fn matches_value(
    name: &str,
    kind: REG_VALUE_TYPE,
    bytes: &[u8],
    roots: [&Path; 2],
    manifest: &velopack::bundle::Manifest,
) -> Result<bool, String> {
    if kind == REG_DWORD {
        let expected = match name {
            "EstimatedSize" => {
                let size = folder_size(&roots[0].join("current"))? / 1024;
                u32::try_from(size).unwrap_or(u32::MAX)
            }
            "NoModify" | "NoRepair" => 1,
            "Language" => 0x0409,
            _ => return Ok(false),
        };
        return Ok(bytes == expected.to_le_bytes());
    }
    if kind != REG_SZ {
        return Ok(false);
    }
    let (pairs, tail) = bytes.as_chunks::<2>();
    let mut wide: Vec<_> = pairs.iter().copied().map(u16::from_le_bytes).collect();
    if !tail.is_empty() || wide.pop() != Some(0) || wide.contains(&0) {
        return Ok(false);
    }
    let value = String::from_utf16(&wide).map_err(|e| e.to_string())?;
    Ok(match name {
        "DisplayName" => value == manifest.title,
        "DisplayVersion" => {
            let version = &manifest.version;
            value == format!("{}.{}.{}", version.major, version.minor, version.patch)
        }
        "Publisher" => value == manifest.authors,
        "InstallDate" => valid_date(&value),
        "DisplayIcon" | "InstallLocation" | "UninstallString" | "QuietUninstallString" => {
            roots.iter().any(|form| {
                let expected = match name {
                    "InstallLocation" => form.display().to_string(),
                    "DisplayIcon" => form
                        .join("current")
                        .join(&manifest.main_exe)
                        .display()
                        .to_string(),
                    _ => format!(
                        "\"{}\" --uninstall{}",
                        form.join("Update.exe").display(),
                        if name == "QuietUninstallString" {
                            " --silent"
                        } else {
                            ""
                        }
                    ),
                };
                value.eq_ignore_ascii_case(&expected)
            })
        }
        _ => false,
    })
}

fn valid_date(value: &str) -> bool {
    // This SDK value is the local calendar date of the prior attempt, not a manifest field.
    if value.len() != 8 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let (Ok(year), Ok(month), Ok(day)) = (
        value[..4].parse(),
        value[4..6].parse::<u8>(),
        value[6..].parse(),
    ) else {
        return false;
    };
    year > 0
        && time::Month::try_from(month)
            .is_ok_and(|month| time::Date::from_calendar_date(year, month, day).is_ok())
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
