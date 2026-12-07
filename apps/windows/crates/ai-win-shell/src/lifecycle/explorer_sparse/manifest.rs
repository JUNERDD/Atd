use super::{Identity, Kind, package_name};
use ai_win_core::{explorer_protocol::CLASS_ID, win_path::is_valid_windows_path_component};
use std::{
    io::Read,
    path::{Component, Path, PathBuf, Prefix},
};
use windows::{
    Data::Xml::Dom::{XmlDocument, XmlLoadSettings},
    Win32::{
        Storage::Packaging::Appx::{APPX_FOOTPRINT_FILE_TYPE_MANIFEST, AppxFactory, IAppxFactory},
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree},
        UI::Shell::SHCreateStreamOnFileEx,
    },
    core::{HSTRING, PWSTR},
};

const LIMIT: usize = 256 * 1024;
const SHELL: &str = "/*[local-name()='Package']/*[local-name()='Applications']/*[local-name()='Application'][@Id='Atd'][@Executable='Atd.exe']";

fn installed_bytes(package_path: &Path) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    std::fs::File::open(package_path.join("AppxManifest.xml"))
        .and_then(|file| file.take((LIMIT + 1) as u64).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}

pub(super) fn installed_kind(package_path: &Path) -> Result<Kind, String> {
    kind(&installed_bytes(package_path)?)
}

fn matches(doc: &XmlDocument, selector: &str) -> Result<u32, String> {
    doc.SelectNodes(&HSTRING::from(selector))
        .and_then(|nodes| nodes.Length())
        .map_err(|e| e.to_string())
}

fn document(bytes: &[u8]) -> Result<XmlDocument, String> {
    if bytes.len() > LIMIT {
        return Err("The Atd package manifest exceeds the size limit.".into());
    }
    let xml = std::str::from_utf8(bytes).map_err(|e| e.to_string())?;
    let doc = XmlDocument::new().map_err(|e| e.to_string())?;
    let settings = XmlLoadSettings::new().map_err(|e| e.to_string())?;
    settings
        .SetProhibitDtd(true)
        .and_then(|()| settings.SetResolveExternals(false))
        .and_then(|()| {
            doc.LoadXmlWithSettings(
                &HSTRING::from(xml.trim_start_matches('\u{feff}')),
                &settings,
            )
        })
        .map_err(|e| e.to_string())?;
    if matches(&doc, SHELL)? != 1 {
        return Err("The Atd package manifest has no unique shell application.".into());
    }
    Ok(doc)
}

#[cfg(feature = "win11-widgets-board")]
pub fn board_provider_declared(
    package_path: &Path,
    class: windows::core::GUID,
) -> Result<bool, String> {
    let doc = document(&installed_bytes(package_path)?)?;
    let provider = "*[local-name()='AppExtension'][@Name='com.microsoft.windows.widgets']";
    if matches(&doc, &format!("//{provider}"))? == 0 {
        return Ok(false);
    }
    let class = format!("{class:?}").to_ascii_uppercase();
    let declared = format!(
        "{SHELL}/*[local-name()='Extensions']/*[local-name()='Extension'][@Category='windows.appExtension']/{provider}[@Id='AtdWidgets']/*[local-name()='Properties']/*[local-name()='WidgetProvider']/*[local-name()='Activation']/*[local-name()='CreateInstance'][translate(@ClassId,'abcdef','ABCDEF')='{class}']"
    );
    if matches(&doc, &declared)? != 1 {
        return Err("The Atd Widgets Board declaration could not be verified.".into());
    }
    Ok(true)
}

fn kind(bytes: &[u8]) -> Result<Kind, String> {
    let doc = document(bytes)?;
    let explorer = "*[local-name()='Extension'][@Category='windows.fileExplorerContextMenus']";
    if matches(&doc, &format!("//{explorer}"))? == 0 {
        return Ok(Kind::Base);
    }
    let menu = format!(
        "{SHELL}/*[local-name()='Extensions']/{explorer}[namespace-uri()='http://schemas.microsoft.com/appx/manifest/desktop/windows10/4']/*[local-name()='FileExplorerContextMenus']"
    );
    if matches(&doc, &menu)? != 1 {
        return Err("The Atd Explorer declaration could not be verified.".into());
    }
    for item in ["*", "Directory"] {
        let class = CLASS_ID;
        let verb = format!(
            "{menu}/*[local-name()='ItemType'][@Type='{item}'][namespace-uri()='http://schemas.microsoft.com/appx/manifest/desktop/windows10/10']/*[local-name()='Verb'][@Id='AtdAddTo'][translate(@Clsid,'abcdef','ABCDEF')='{class}']"
        );
        if matches(&doc, &verb)? != 1 {
            return Err(format!(
                "The Atd Explorer verb for {item} could not be verified."
            ));
        }
    }
    Ok(Kind::Modern)
}

pub(super) fn archive(
    archive: &Path,
    requested: Kind,
) -> Result<(std::fs::File, Identity), String> {
    let file = crate::authenticode::hold(archive)?;
    if !cfg!(debug_assertions) {
        let pin =
            option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or("Missing Atd MSIX signer pin.")?;
        crate::authenticode::product(archive, &file, pin)?;
    }
    let identity = read_archive(archive, requested)?;
    Ok((file, identity))
}

pub fn normalize_selection(path: &Path) -> Option<PathBuf> {
    let text = path.to_str()?;
    let candidate = if let Some(unc) = text
        .get(..8)
        .filter(|prefix| prefix.eq_ignore_ascii_case(r"\\?\UNC\"))
    {
        PathBuf::from(format!(r"\\{}", &text[unc.len()..]))
    } else {
        PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(text))
    };
    absolute_selection(&candidate).then_some(candidate)
}

pub fn absolute_selection(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    path.is_absolute()
        && matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(..))
        && path
            .to_str()
            .is_some_and(|text| !text.chars().any(char::is_control) && !text.ends_with([' ', '.']))
        && path.components().skip(1).all(|part| match part {
            Component::RootDir => true,
            Component::Normal(name) => name.to_str().is_some_and(is_valid_windows_path_component),
            _ => false,
        })
}

fn read_archive(archive: &Path, requested: Kind) -> Result<Identity, String> {
    if !absolute_selection(archive)
        || !archive
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("msix"))
    {
        return Err("Use an absolute path to a signed Atd MSIX.".into());
    }
    let expected_publisher =
        option_env!("ATD_WINDOWS_PACKAGE_PUBLISHER").ok_or("This build has no MSIX identity.")?;
    // SAFETY: The calling thread owns its COM apartment. The bounded read uses an existing
    // manifest stream. PackageManager validates the archive signature when deploying it.
    unsafe {
        let factory: IAppxFactory = CoCreateInstance(&AppxFactory, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| e.to_string())?;
        let stream =
            SHCreateStreamOnFileEx(&HSTRING::from(archive.as_os_str()), 0x20, 0, false, None)
                .map_err(|e| e.to_string())?;
        let reader = factory
            .CreatePackageReader(&stream)
            .map_err(|e| e.to_string())?;
        let id = reader
            .GetManifest()
            .and_then(|manifest| manifest.GetPackageId())
            .map_err(|e| e.to_string())?;
        if read_id(id.GetName())? != package_name()
            || read_id(id.GetPublisher())? != expected_publisher
        {
            return Err(
                "The MSIX publisher or package profile does not match this Atd executable.".into(),
            );
        }
        let content = reader
            .GetFootprintFile(APPX_FOOTPRINT_FILE_TYPE_MANIFEST)
            .and_then(|file| file.GetStream())
            .map_err(|e| e.to_string())?;
        let mut bytes = vec![0_u8; LIMIT + 1];
        let mut read = 0;
        content
            .Read(
                bytes.as_mut_ptr().cast(),
                bytes.len() as u32,
                Some(&mut read),
            )
            .ok()
            .map_err(|e| e.to_string())?;
        let kind = kind(&bytes[..read as usize])?;
        if kind != requested {
            return Err(format!(
                "Expected a {requested:?} Atd MSIX, found {kind:?}."
            ));
        }
        let version = id.GetVersion().map_err(|e| e.to_string())?;
        Ok(Identity {
            full_name: read_id(id.GetPackageFullName())?,
            version: [48, 32, 16, 0].map(|shift| (version >> shift) as u16),
            kind,
        })
    }
}

fn read_id(text: windows::core::Result<PWSTR>) -> Result<String, String> {
    let text = text.map_err(|e| e.to_string())?;
    // SAFETY: Appx manifest string getters return caller-owned CoTaskMem strings.
    unsafe {
        let value = text.to_string().map_err(|e| e.to_string());
        CoTaskMemFree(Some(text.as_ptr().cast()));
        value
    }
}
