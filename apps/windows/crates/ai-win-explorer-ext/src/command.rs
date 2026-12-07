use crate::{
    factory::{CLASS, Lifetime},
    handoff::{deliver, normalize_selection},
    protocol::MAX_PATHS,
};
use std::{
    ffi::OsString,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Foundation::{E_FAIL, E_INVALIDARG, E_NOTIMPL, E_OUTOFMEMORY, HMODULE},
        Globalization::GetUserDefaultUILanguage,
        System::{
            Com::{CoTaskMemAlloc, CoTaskMemFree, IBindCtx},
            LibraryLoader::{
                GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
                GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, GetModuleFileNameW,
                GetModuleHandleExW,
            },
            SystemServices::SFGAO_FILESYSTEM,
        },
        UI::Shell::{
            ECF_DEFAULT, ECS_ENABLED, ECS_HIDDEN, IEnumExplorerCommand, IExplorerCommand,
            IExplorerCommand_Impl, IShellItemArray, SIATTRIBFLAGS_AND, SIGDN_FILESYSPATH,
        },
    },
    core::{BOOL, Error, GUID, PCWSTR, PWSTR, Ref, Result, implement},
};

#[implement(IExplorerCommand)]
pub(crate) struct AddToAtd {
    _life: Lifetime,
}

impl AddToAtd {
    pub fn new() -> Self {
        Self {
            _life: Lifetime::new(),
        }
    }
}

impl IExplorerCommand_Impl for AddToAtd_Impl {
    fn GetTitle(&self, _: Ref<IShellItemArray>) -> Result<PWSTR> {
        // SAFETY: This reads the calling user's UI language, without retaining Win32 state.
        let chinese = unsafe { GetUserDefaultUILanguage() } & 0x03ff == 4;
        let title = match (chinese, cfg!(debug_assertions)) {
            (true, true) => "添加到 Atd Dev",
            (true, false) => "添加到 Atd",
            (false, true) => "Add to Atd Dev",
            (false, false) => "Add to Atd",
        };
        allocate(title.encode_utf16())
    }

    fn GetIcon(&self, _: Ref<IShellItemArray>) -> Result<PWSTR> {
        use std::os::windows::ffi::OsStrExt;
        let image = app_image()?;
        allocate(image.as_os_str().encode_wide().chain(",0".encode_utf16()))
    }

    fn GetToolTip(&self, _: Ref<IShellItemArray>) -> Result<PWSTR> {
        Err(E_NOTIMPL.into())
    }

    fn GetCanonicalName(&self) -> Result<GUID> {
        Ok(CLASS)
    }

    fn GetState(&self, items: Ref<IShellItemArray>, _: BOOL) -> Result<u32> {
        let available = items.as_ref().is_some_and(|items| {
            // SAFETY: Explorer owns the array. A bounded property query checks all of its items
            // for filesystem backing without reading their contents.
            unsafe {
                items
                    .GetCount()
                    .is_ok_and(|count| (1..=MAX_PATHS).contains(&(count as usize)))
                    && items
                        .GetAttributes(SIATTRIBFLAGS_AND, SFGAO_FILESYSTEM)
                        .is_ok_and(|attrs| attrs.contains(SFGAO_FILESYSTEM))
            }
        });
        Ok(if available {
            ECS_ENABLED.0
        } else {
            ECS_HIDDEN.0
        } as u32)
    }

    fn Invoke(&self, items: Ref<IShellItemArray>, _: Ref<IBindCtx>) -> Result<()> {
        let files = selection(items.as_ref().ok_or(E_INVALIDARG)?)?;
        let image = app_image()?;
        deliver(&image, &files).map_err(|message| Error::new(E_FAIL, message))
    }

    fn GetFlags(&self) -> Result<u32> {
        Ok(ECF_DEFAULT.0 as u32)
    }

    fn EnumSubCommands(&self) -> Result<IEnumExplorerCommand> {
        Err(E_NOTIMPL.into())
    }
}

fn selection(items: &IShellItemArray) -> Result<Vec<PathBuf>> {
    // SAFETY: Each item and its allocated display name live through the copy below.
    unsafe {
        let count = items.GetCount()? as usize;
        if !(1..=MAX_PATHS).contains(&count) {
            return Err(E_INVALIDARG.into());
        }
        let mut paths = Vec::with_capacity(count);
        for index in 0..count {
            let item = items.GetItemAt(index as u32)?;
            let raw = item.GetDisplayName(SIGDN_FILESYSPATH)?;
            if raw.is_null() {
                return Err(E_INVALIDARG.into());
            }
            let copied = OsString::from_wide(raw.as_wide());
            CoTaskMemFree(Some(raw.as_ptr().cast()));
            let path = normalize_selection(Path::new(&copied)).ok_or(E_INVALIDARG)?;
            paths.push(path);
        }
        Ok(paths)
    }
}

fn app_image() -> Result<PathBuf> {
    let mut module = HMODULE::default();
    let mut file = vec![0u16; 32768];
    // SAFETY: FROM_ADDRESS interprets the argument as an address in this live module. Both
    // output allocations cover their requested Win32 buffers.
    let count = unsafe {
        GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            PCWSTR(app_image as *const () as *const u16),
            &mut module,
        )?;
        GetModuleFileNameW(Some(module), &mut file) as usize
    };
    if count == 0 || count >= file.len() {
        return Err(E_FAIL.into());
    }
    let name = OsString::from_wide(&file[..count]);
    let directory = Path::new(&name)
        .parent()
        .ok_or(E_FAIL)?
        .canonicalize()
        .map_err(|_| Error::from_hresult(E_FAIL))?;
    let expected = directory.join("Atd.exe");
    if expected.canonicalize().ok().as_ref() != Some(&expected) {
        return Err(E_FAIL.into());
    }
    Ok(expected)
}

fn allocate(text: impl IntoIterator<Item = u16>) -> Result<PWSTR> {
    let text: Vec<_> = text.into_iter().chain([0]).collect();
    // SAFETY: COM owns the resulting CoTaskMem string. Copy includes its terminating NUL.
    unsafe {
        let pointer = CoTaskMemAlloc(text.len() * size_of::<u16>()).cast::<u16>();
        if pointer.is_null() {
            return Err(E_OUTOFMEMORY.into());
        }
        pointer.copy_from_nonoverlapping(text.as_ptr(), text.len());
        Ok(PWSTR(pointer))
    }
}
