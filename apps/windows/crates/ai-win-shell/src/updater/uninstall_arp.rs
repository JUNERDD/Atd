use super::{partial_arp::key_state, uninstall::KEY, uninstall_bootstrap};
use std::path::{Path, PathBuf};
use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND},
        System::Registry::*,
    },
    core::{HSTRING, PCWSTR},
};

const OWNERSHIP_VALUES: &[&str] = &[
    "DisplayIcon",
    "InstallLocation",
    "UninstallString",
    "QuietUninstallString",
];
const OTHER_VELOPACK_VALUES: &[&str] = &[
    "DisplayName",
    "DisplayVersion",
    "InstallDate",
    "Publisher",
    "EstimatedSize",
    "NoModify",
    "NoRepair",
    "Language",
];

struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        // SAFETY: Only handles returned by the HKCU open/create calls become owned keys.
        let _ = unsafe { RegCloseKey(self.0) };
    }
}

impl Key {
    fn existing() -> Result<Option<Self>, String> {
        let mut key = HKEY::default();
        // SAFETY: Query the fixed per-user key using a live output slot. Never open its parent
        // for updates; a missing key is distinguished from other registry errors.
        unsafe {
            let status = RegOpenKeyExW(
                HKEY_CURRENT_USER,
                &HSTRING::from(KEY),
                None,
                KEY_QUERY_VALUE,
                &mut key,
            );
            if matches!(status, ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND) {
                return Ok(None);
            }
            status.ok().map_err(|error| error.to_string())?;
        }
        Ok(Some(Self(key)))
    }

    fn prepare_restore() -> Result<(Self, bool), String> {
        let mut key = HKEY::default();
        let mut disposition = REG_CREATE_KEY_DISPOSITION::default();
        // SAFETY: The path and write authority are limited to Atd's HKCU entry; an open
        // existing key is still verified before it can be written.
        unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                &HSTRING::from(KEY),
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE | KEY_QUERY_VALUE,
                None,
                &mut key,
                Some(&mut disposition),
            )
        }
        .ok()
        .map_err(|error| error.to_string())?;
        Ok((Self(key), disposition == REG_CREATED_NEW_KEY))
    }

    fn value(&self, name: &str) -> Result<Option<Value>, String> {
        let name = HSTRING::from(name);
        let mut kind = REG_VALUE_TYPE::default();
        let mut size = 0;
        // SAFETY: Same held key for both queries. The second output is bounded by the first.
        unsafe {
            let status =
                RegQueryValueExW(self.0, &name, None, Some(&mut kind), None, Some(&mut size));
            if status == ERROR_FILE_NOT_FOUND {
                return Ok(None);
            }
            status.ok().map_err(|error| error.to_string())?;
            if size > 65536 {
                return Err("Unexpected oversized Atd uninstall registry value.".into());
            }
            let mut bytes = vec![0u8; size as usize];
            RegQueryValueExW(
                self.0,
                &name,
                None,
                Some(&mut kind),
                Some(bytes.as_mut_ptr()),
                Some(&mut size),
            )
            .ok()
            .map_err(|error| error.to_string())?;
            bytes.truncate(size as usize);
            Ok(Some(Value { kind, bytes }))
        }
    }

    fn write(&self, name: &str, value: &Value) -> Result<(), String> {
        // SAFETY: Write only captured bytes using the exact verified key handle.
        unsafe {
            RegSetValueExW(
                self.0,
                &HSTRING::from(name),
                None,
                value.kind,
                Some(&value.bytes),
            )
        }
        .ok()
        .map_err(|error| error.to_string())
    }
}

#[derive(PartialEq, Eq)]
struct Value {
    kind: REG_VALUE_TYPE,
    bytes: Vec<u8>,
}

pub(super) struct Snapshot(Vec<(&'static str, Value)>);

impl Snapshot {
    pub(super) fn capture(root: &Path, pin: &str) -> Result<Self, String> {
        let key = Key::existing()?.ok_or("The Atd uninstall registration is missing.")?;
        let mut values = Vec::new();
        for &name in OWNERSHIP_VALUES.iter().chain(OTHER_VELOPACK_VALUES) {
            if let Some(value) = key.value(name)? {
                values.push((name, value));
            }
        }
        let matching: Vec<_> = values.iter().map(|&(name, _)| name).collect();
        if !has_authority(&matching) {
            return Err("The Atd uninstall registration lost its ownership information.".into());
        }
        let captured = Self(values);
        captured.check_owner(root, pin)?;
        captured.confirm(&key)?;
        Ok(captured)
    }

    fn check_owner(&self, root: &Path, pin: &str) -> Result<(), String> {
        let text = |name: &str| -> Result<String, String> {
            let value = self
                .0
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value)
                .ok_or_else(foreign)?;
            let (words, tail) = value.bytes.as_chunks::<2>();
            let mut words: Vec<_> = words.iter().copied().map(u16::from_le_bytes).collect();
            if value.kind != REG_SZ
                || !tail.is_empty()
                || words.pop() != Some(0)
                || words.contains(&0)
            {
                return Err(foreign());
            }
            String::from_utf16(&words).map_err(|_| foreign())
        };
        let current = root.join("current");
        for (name, expected) in [
            ("InstallLocation", root.to_owned()),
            ("DisplayIcon", current.join("atd-install-integration.exe")),
        ] {
            if Path::new(&text(name)?).canonicalize().ok() != Some(expected) {
                return Err(foreign());
            }
        }
        let plain = current
            .to_str()
            .and_then(|path| path.strip_prefix(r"\\?\"))
            .map(PathBuf::from)
            .ok_or_else(foreign)?;
        for (name, silent) in [("UninstallString", false), ("QuietUninstallString", true)] {
            let actual = text(name)?;
            if actual != uninstall_bootstrap::for_leaf(&current, silent, pin)?
                && actual != uninstall_bootstrap::for_leaf(&plain, silent, pin)?
            {
                return Err(foreign());
            }
        }
        Ok(())
    }

    pub(super) fn confirm_remaining(&self) -> Result<(), String> {
        if let Some(key) = Key::existing()? {
            self.confirm(&key)?;
        }
        Ok(())
    }

    pub(super) fn restore(&self) -> Result<(), String> {
        let (key, created) = Key::prepare_restore()?;
        if !created {
            self.confirm(&key)?;
        }
        for (name, value) in &self.0 {
            key.write(name, value)?;
        }
        Ok(())
    }

    fn confirm(&self, key: &Key) -> Result<(), String> {
        let initial = key_state(key.0)?;
        let (subkeys, count, _) = initial;
        if subkeys != 0 || count as usize > self.0.len() {
            return Err(foreign());
        }
        let mut matching = Vec::new();
        for (name, original) in &self.0 {
            if let Some(observed) = key.value(name)? {
                if observed != *original {
                    return Err(foreign());
                }
                matching.push(*name);
            }
        }
        if count as usize != matching.len()
            || !has_authority(&matching)
            || key_state(key.0)? != initial
        {
            return Err(foreign());
        }
        Ok(())
    }
}

fn foreign() -> String {
    "A different uninstall registration replaced Atd's ownership.".into()
}

fn has_authority(matching: &[&str]) -> bool {
    OWNERSHIP_VALUES.iter().all(|name| matching.contains(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foreign_same_name_key_cannot_be_completed_into_atd_registration() {
        assert!(!has_authority(&[]));
        assert!(!has_authority(&["DisplayName", "InstallLocation"]));
        assert!(has_authority(OWNERSHIP_VALUES));
    }
}
