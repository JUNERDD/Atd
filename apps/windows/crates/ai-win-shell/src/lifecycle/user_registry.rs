use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, WIN32_ERROR},
        System::Registry::*,
    },
    core::{HSTRING, PCWSTR},
};

fn missing(status: WIN32_ERROR) -> bool {
    matches!(status, ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND)
}

pub(super) fn read(
    key: &str,
    name: PCWSTR,
    kind: REG_ROUTINE_FLAGS,
    max: u32,
) -> Result<Option<Vec<u8>>, String> {
    let key = HSTRING::from(key);
    let mut size = 0;
    // SAFETY: Size and buffer are supplied by the caller of RegGetValueW and checked before use.
    unsafe {
        let query = RegGetValueW(
            HKEY_CURRENT_USER,
            &key,
            name,
            kind,
            None,
            None,
            Some(&mut size),
        );
        if missing(query) {
            return Ok(None);
        }
        query.ok().map_err(|e| e.to_string())?;
        if size > max {
            return Err("Registry value is too large.".into());
        }
        let mut bytes = vec![0; size as usize];
        RegGetValueW(
            HKEY_CURRENT_USER,
            &key,
            name,
            kind,
            None,
            Some(bytes.as_mut_ptr().cast()),
            Some(&mut size),
        )
        .ok()
        .map_err(|e| e.to_string())?;
        bytes.truncate(size as usize);
        Ok(Some(bytes))
    }
}

pub(super) fn text(key: &str, name: PCWSTR) -> Result<Option<String>, String> {
    read(key, name, RRF_RT_REG_SZ, 65536)?
        .map(|bytes| {
            let (pairs, tail) = bytes.as_chunks::<2>();
            let mut wide: Vec<_> = pairs.iter().copied().map(u16::from_le_bytes).collect();
            if !tail.is_empty() || wide.pop() != Some(0) || wide.contains(&0) {
                return Err("Invalid registry string.".into());
            }
            String::from_utf16(&wide).map_err(|e| e.to_string())
        })
        .transpose()
}

pub(super) fn set_text(key: &str, name: PCWSTR, value: &str) -> Result<(), String> {
    if text(key, name)?.as_deref() == Some(value) {
        return Ok(());
    }
    let value = HSTRING::from(value);
    // SAFETY: The supplied HSTRING remains live and includes its UTF-16 terminator.
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            &HSTRING::from(key),
            name,
            REG_SZ.0,
            Some(value.as_ptr().cast()),
            (2 * (value.len() + 1)) as u32,
        )
    }
    .ok()
    .map_err(|e| e.to_string())
}

pub(super) fn delete_value(key: &str, name: PCWSTR) -> Result<(), String> {
    // SAFETY: This deletes only the named value of a fixed per-user registry path.
    let status = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, &HSTRING::from(key), name) };
    if missing(status) {
        return Ok(());
    }
    status.ok().map_err(|e| e.to_string())
}

pub(super) fn empty(key: &str) -> Result<bool, String> {
    let mut handle = HKEY::default();
    let mut children = 0;
    let mut values = 0;
    // SAFETY: The opened key is read-only and closed on each return after opening.
    unsafe {
        let status = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(key),
            None,
            KEY_READ,
            &mut handle,
        );
        if missing(status) {
            return Ok(true);
        }
        status.ok().map_err(|e| e.to_string())?;
        let result = RegQueryInfoKeyW(
            handle,
            None,
            None,
            None,
            Some(&mut children),
            None,
            None,
            Some(&mut values),
            None,
            None,
            None,
            None,
        );
        let _ = RegCloseKey(handle);
        result.ok().map_err(|e| e.to_string())?;
    }
    Ok(children == 0 && values == 0)
}

pub(super) fn delete_empty(key: &str) -> Result<(), String> {
    if !empty(key)? {
        return Ok(());
    }
    // SAFETY: The caller checked this fixed HKCU subkey for ownership and remaining values.
    let status = unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, &HSTRING::from(key)) };
    if missing(status) {
        return Ok(());
    }
    status.ok().map_err(|e| e.to_string())
}
