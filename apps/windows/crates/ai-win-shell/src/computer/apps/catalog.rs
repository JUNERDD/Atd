use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Component, Path, PathBuf},
};
use windows::{
    Win32::{Foundation::PROPERTYKEY, System::Com::CoTaskMemFree, UI::Shell::*},
    core::{GUID, Interface, PWSTR, w},
};

/// `System.Link.TargetParsingPath` (`PKEY_Link_TargetParsingPath`).
pub(super) const LINK_TARGET_PARSING_PATH_KEY: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0xb9b4b3fc_2b51_4a42_b5d8_324146afcf25),
    pid: 2,
};

/// `System.AppUserModel.ID` (`PKEY_AppUserModel_ID`).
const APP_USER_MODEL_ID_KEY: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
    pid: 5,
};

#[derive(Clone)]
pub(in super::super) struct Application {
    pub id: String,
    pub name: String,
    pub path: Option<PathBuf>,
    pub shell_name: String,
}

pub(super) fn string(value: PWSTR) -> Option<String> {
    // SAFETY: IShellItem property and display name methods transfer a task-allocated string.
    unsafe {
        let out = value.to_string().ok();
        CoTaskMemFree(Some(value.0.cast()));
        out.filter(|s| !s.is_empty())
    }
}

pub(in super::super) fn executable(path: &Path) -> Option<PathBuf> {
    // Never resolve a UNC/device path or follow an installation entry onto a network share.
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return None;
    };
    if !matches!(prefix.kind(), std::path::Prefix::Disk(_))
        || !path.is_absolute()
        || !path.extension()?.eq_ignore_ascii_case("exe")
    {
        return None;
    }
    let resolved = path.canonicalize().ok()?;
    let local = resolved.to_str()?.strip_prefix(r"\\?\")?;
    (local.as_bytes().get(1) == Some(&b':') && resolved.is_file()).then(|| PathBuf::from(local))
}

pub(super) fn app(path: PathBuf, name: String) -> Application {
    let shell_name = path.to_string_lossy().to_string();
    let id = format!(
        "win32.{:x}",
        Sha256::digest(shell_name.to_lowercase().as_bytes())
    );
    Application {
        id,
        name,
        path: Some(path),
        shell_name,
    }
}

pub(in super::super) fn catalog() -> Vec<Application> {
    let mut apps = BTreeMap::new();
    // SAFETY: the calling thread owns a COM apartment. Only installed AppsFolder metadata is read.
    unsafe {
        if let Ok(items) =
            SHCreateItemFromParsingName::<_, _, IShellItem>(w!("shell:AppsFolder"), None).and_then(
                |folder| folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems),
            )
        {
            for _ in 0..4096 {
                let mut slot = [None];
                if items.Next(&mut slot, None).is_err() {
                    break;
                }
                let Some(item) = slot[0].take() else { break };
                let Some(name) = item
                    .GetDisplayName(SIGDN_NORMALDISPLAY)
                    .ok()
                    .and_then(string)
                else {
                    continue;
                };
                let Ok(props) = item.cast::<IShellItem2>() else {
                    continue;
                };
                let entry = if let Some(path) = props
                    .GetString(&LINK_TARGET_PARSING_PATH_KEY)
                    .ok()
                    .and_then(string)
                    .and_then(|s| executable(Path::new(&s)))
                {
                    app(path, name)
                } else if let Some(id) = props
                    .GetString(&APP_USER_MODEL_ID_KEY)
                    .ok()
                    .and_then(string)
                    .filter(|s| s.contains('!') && s.len() <= 255 && !s.contains(['/', '\\']))
                {
                    Application {
                        shell_name: format!("shell:AppsFolder\\{id}"),
                        id,
                        name,
                        path: None,
                    }
                } else {
                    continue;
                };
                apps.insert(entry.id.clone(), entry);
            }
        }
    }
    super::registry::extend(&mut apps);
    let mut entries: Vec<_> = apps
        .into_values()
        .filter(|a| a.name.encode_utf16().count() <= 255)
        .collect();
    entries.sort_by_cached_key(|a| a.name.to_lowercase());
    entries.truncate(2048);
    entries
}
