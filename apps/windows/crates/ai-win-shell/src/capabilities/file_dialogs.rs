use ai_win_core::capabilities::files::{filter, safe_name};
use serde_json::Value;
use std::{ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf};
use windows::{
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::*,
        UI::Shell::{Common::COMDLG_FILTERSPEC, *},
    },
    core::{HSTRING, PCWSTR},
};

fn path(item: &IShellItem) -> windows::core::Result<PathBuf> {
    // SAFETY: Shell owns a newly allocated wide string, freed after copying its code units.
    unsafe {
        let text = item.GetDisplayName(SIGDN_FILESYSPATH)?;
        let result = OsString::from_wide(text.as_wide());
        CoTaskMemFree(Some(text.as_ptr().cast()));
        Ok(result.into())
    }
}

fn chosen(result: windows::core::Result<()>) -> Result<bool, String> {
    match result {
        Ok(()) => Ok(true),
        Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

pub fn pick(
    owner: HWND,
    types: &Value,
    multiple: bool,
    folders: bool,
) -> Result<Vec<PathBuf>, String> {
    fn select(
        owner: HWND,
        types: &Value,
        multiple: bool,
        folders: bool,
    ) -> windows::core::Result<Option<IFileOpenDialog>> {
        // SAFETY: The dialog and its modal loop belong to this STA; the filters live through Show.
        unsafe {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            let mut options =
                dialog.GetOptions()? | FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST | FOS_NOCHANGEDIR;
            if multiple {
                options |= FOS_ALLOWMULTISELECT;
            }
            if folders {
                options |= FOS_PICKFOLDERS;
            }
            dialog.SetOptions(options)?;
            let mut names = Vec::new();
            if let Some(types) = types.as_array() {
                for id in types.iter().filter_map(Value::as_str) {
                    if let Some(spec) = filter(id) {
                        names.push((HSTRING::from(id), HSTRING::from(spec)));
                    }
                }
                if !types.is_empty() && names.is_empty() {
                    return Err(windows::Win32::Foundation::E_INVALIDARG.into());
                }
            }
            let filters: Vec<_> = names
                .iter()
                .map(|(name, spec)| COMDLG_FILTERSPEC {
                    pszName: PCWSTR(name.as_ptr()),
                    pszSpec: PCWSTR(spec.as_ptr()),
                })
                .collect();
            if !filters.is_empty() {
                dialog.SetFileTypes(&filters)?;
            }
            match dialog.Show(Some(owner)) {
                Ok(()) => Ok(Some(dialog)),
                Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => Ok(None),
                Err(e) => Err(e),
            }
        }
    }
    let Some(dialog) = select(owner, types, multiple, folders).map_err(|e| e.to_string())? else {
        return Ok(vec![]);
    };
    // SAFETY: Show completed; results and their COM items stay live while read.
    unsafe {
        let items = dialog.GetResults().map_err(|e| e.to_string())?;
        let n = items.GetCount().map_err(|e| e.to_string())?;
        if n > 10 {
            return Err("Choose up to ten items at a time.".into());
        }
        (0..n)
            .map(|i| {
                items
                    .GetItemAt(i)
                    .and_then(|item| path(&item))
                    .map_err(|e| e.to_string())
            })
            .collect()
    }
}

pub fn save(owner: HWND, name: &str) -> Result<Option<PathBuf>, String> {
    let name = safe_name(name).ok_or("Invalid file name")?;
    // SAFETY: The caller has a live STA owner throughout the modal loop.
    unsafe {
        let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| e.to_string())?;
        let opts = dialog.GetOptions().map_err(|e| e.to_string())?
            | FOS_FORCEFILESYSTEM
            | FOS_OVERWRITEPROMPT
            | FOS_NOCHANGEDIR;
        dialog.SetOptions(opts).map_err(|e| e.to_string())?;
        dialog
            .SetFileName(&HSTRING::from(name))
            .map_err(|e| e.to_string())?;
        if !chosen(dialog.Show(Some(owner)))? {
            return Ok(None);
        }
        dialog
            .GetResult()
            .and_then(|item| path(&item))
            .map(Some)
            .map_err(|e| e.to_string())
    }
}
