//! Windows path spelling shared by the scope, watcher and query parser.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf, Prefix};

use windows_sys::Win32::Globalization::{CSTR_EQUAL, CompareStringOrdinal};

use super::RootSpec;

pub(crate) fn canonicalize(path: &Path) -> std::io::Result<PathBuf> {
    let path = path.canonicalize()?;
    let short = dunce::simplified(&path);
    if short != path && windows_display_path(short).is_some() {
        return Ok(short.to_path_buf());
    }
    Ok(path)
}

/// Converts a resolved Windows file path to ordinary drive or UNC spelling, including long
/// paths. A name that ordinary Win32 path parsing could reinterpret has no safe display path.
pub fn windows_display_path(path: &Path) -> Option<PathBuf> {
    let mut components = path.components();
    let Component::Prefix(prefix) = components.next()? else {
        return None;
    };
    let mut display = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
            if components.next()? != Component::RootDir {
                return None;
            }
            PathBuf::from(format!("{}:\\", char::from(letter)))
        }
        Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
            let (server, share) = (server.to_str()?, share.to_str()?);
            if !ordinary_component(server) || !ordinary_component(share) {
                return None;
            }
            PathBuf::from(format!(r"\\{server}\{share}"))
        }
        _ => return None,
    };
    for component in components {
        match component {
            Component::RootDir => {}
            Component::Normal(name) => {
                let name = name.to_str()?;
                if !ordinary_component(name) || dos_device_name(name) {
                    return None;
                }
                display.push(name);
            }
            _ => return None,
        }
    }
    Some(display)
}

fn ordinary_component(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(' ')
        && !name.ends_with([' ', '.'])
        && !name.bytes().any(|byte| {
            matches!(
                byte,
                0..=31 | b'<' | b'>' | b':' | b'"' | b'/' | b'\\' | b'|' | b'?' | b'*'
            )
        })
}

fn dos_device_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ');
    ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"]
        .iter()
        .any(|device| stem.eq_ignore_ascii_case(device))
        || (stem.get(..3).is_some_and(|prefix| {
            prefix.eq_ignore_ascii_case("COM") || prefix.eq_ignore_ascii_case("LPT")
        }) && matches!(
            stem.get(3..),
            Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
        ))
}

pub(crate) fn same_path(path: &Path, other: &Path) -> bool {
    relative_to(path, other).is_some_and(|below| below.as_os_str().is_empty())
}

pub(crate) fn at_or_below(path: &Path, root: &Path) -> bool {
    relative_to(path, root).is_some()
}

pub(crate) fn relative_to<'a>(path: &'a Path, root: &Path) -> Option<&'a Path> {
    if let Ok(below) = path.strip_prefix(root) {
        return Some(below);
    }
    let mut remaining = path.components();
    for base in root.components() {
        if !matches_component(remaining.next()?, base) {
            return None;
        }
    }
    Some(remaining.as_path())
}

fn matches_component(left: Component<'_>, right: Component<'_>) -> bool {
    if left == right {
        return true;
    }
    match (left, right) {
        (Component::Normal(a), Component::Normal(b)) => matches_name(a, b),
        (Component::Prefix(a), Component::Prefix(b)) => match (a.kind(), b.kind()) {
            (
                Prefix::Disk(a) | Prefix::VerbatimDisk(a),
                Prefix::Disk(b) | Prefix::VerbatimDisk(b),
            ) => a == b,
            (
                Prefix::UNC(a, b) | Prefix::VerbatimUNC(a, b),
                Prefix::UNC(c, d) | Prefix::VerbatimUNC(c, d),
            ) => matches_name(a, c) && matches_name(b, d),
            (Prefix::DeviceNS(a), Prefix::DeviceNS(b))
            | (Prefix::Verbatim(a), Prefix::Verbatim(b)) => matches_name(a, b),
            _ => false,
        },
        _ => false,
    }
}

fn matches_name(left: &OsStr, right: &OsStr) -> bool {
    if left == right {
        return true;
    }
    let (a, b) = (left.as_encoded_bytes(), right.as_encoded_bytes());
    if a.is_ascii() && b.is_ascii() {
        return a.eq_ignore_ascii_case(b);
    }
    let left: Vec<u16> = left.encode_wide().collect();
    let right: Vec<u16> = right.encode_wide().collect();
    // SAFETY: both UTF-16 buffers are initialized and live up to their supplied lengths.
    unsafe {
        CompareStringOrdinal(
            left.as_ptr(),
            left.len() as i32,
            right.as_ptr(),
            right.len() as i32,
            1,
        ) == CSTR_EQUAL
    }
}

pub(super) fn add_onedrive_roots(roots: &mut Vec<RootSpec>, home: &Path) {
    let Some(profile) = std::env::var_os("USERPROFILE") else {
        return;
    };
    let (Ok(home), Ok(profile)) = (canonicalize(home), canonicalize(Path::new(&profile))) else {
        return;
    };
    // An explicit alternate home is its own scope, including temporary test homes.
    if !same_path(&home, &profile) {
        return;
    }
    let candidates = [
        ("OneDrive", "OneDrive"),
        ("OneDriveCommercial", "OneDrive Commercial"),
    ];
    append_cloud_roots(
        roots,
        &home,
        candidates.into_iter().filter_map(|(variable, label)| {
            let path = std::env::var_os(variable)?.into();
            Some((path, label))
        }),
    );
}

fn append_cloud_roots<'a>(
    roots: &mut Vec<RootSpec>,
    home: &Path,
    candidates: impl IntoIterator<Item = (PathBuf, &'a str)>,
) {
    for (path, label) in candidates {
        if !path.is_absolute() {
            continue;
        }
        let Ok(path) = canonicalize(&path) else {
            continue;
        };
        if !path.is_dir()
            || at_or_below(home, &path)
            || at_or_below(&path, home)
            || roots.iter().any(|root| at_or_below(&path, &root.path))
        {
            continue;
        }
        roots.retain(|root| root.skips_system_folder || !at_or_below(&root.path, &path));
        roots.push(RootSpec {
            path,
            label: label.into(),
            skips_system_folder: false,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_paths_remove_verbatim_prefixes_even_beyond_max_path() {
        let folder = "documents".repeat(16);
        let below = format!(r"{folder}\{folder}\报告.md");
        for (resolved, display) in [
            (format!(r"\\?\C:\{below}"), format!(r"C:\{below}")),
            (
                format!(r"\\?\UNC\Server\Share\{below}"),
                format!(r"\\Server\Share\{below}"),
            ),
        ] {
            let expected = Some(PathBuf::from(&display));
            assert!(display.encode_utf16().count() > 260);
            assert_eq!(windows_display_path(Path::new(&resolved)), expected);
            assert_eq!(windows_display_path(Path::new(&display)), expected);
        }
        assert_eq!(
            windows_display_path(Path::new(r"\\?\UNC\Server\Share")),
            Some(PathBuf::from(r"\\Server\Share"))
        );
    }

    #[test]
    fn display_paths_reject_components_reinterpreted_by_win32() {
        for path in [
            r"C:relative.md",
            r"\\?\C:",
            r"\\.\PhysicalDrive0",
            r"\\?\Volume{11111111-1111-1111-1111-111111111111}\report.md",
            r"\\?\C:\files\report.md.",
            r"\\?\C:\files \report.md",
            r"\\?\C:\files\CON .txt",
            r"\\?\C:\files\NUL\report.md",
            r"\\?\C:\files\CONOUT$.md",
            r"\\?\C:\files\lPt¹.md",
            r"\\?\UNC\Server\Share\report.md ",
            r"\\?\UNC\Server\Share\..\report.md",
            r"\\?\UNC\Server\Share\notes/other.md",
            r"C:\files\target.md:ads",
        ] {
            assert_eq!(windows_display_path(Path::new(path)), None, "{path}");
        }
        let ordinary = Path::new(r"C:\files\COM10.md");
        assert_eq!(windows_display_path(ordinary).as_deref(), Some(ordinary));
    }

    #[test]
    fn scope_paths_compare_at_component_boundaries() {
        let home = Path::new(r"C:\Users\Émilie");
        let seen = Path::new(r"\\?\c:\users\émilie\Mixed\a.md");
        assert_eq!(relative_to(seen, home), Some(Path::new(r"Mixed\a.md")));
        assert!(same_path(home, Path::new(r"c:/users/émilie/")));
        assert!(!at_or_below(Path::new(r"C:\Users\Émilie2\a.md"), home));
        assert!(!at_or_below(Path::new(r"C:Users\Émilie\a.md"), home));
        assert!(!same_path(Path::new("C:"), Path::new(r"C:\")));
        assert!(same_path(
            Path::new(r"\\Server\Share\a"),
            Path::new(r"\\?\UNC\server\share\A")
        ));
    }

    #[test]
    fn onedrive_adds_only_distinct_external_folders() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("Alice");
        let inside = home.join("OneDrive");
        let outside = temp.path().join("AliceBackup/OneDrive");
        let commercial = temp.path().join("Work/OneDrive");
        for dir in [&inside, &outside, &commercial] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let mut roots = vec![RootSpec {
            path: home.clone(),
            label: String::new(),
            skips_system_folder: true,
        }];
        append_cloud_roots(
            &mut roots,
            &canonicalize(&home).unwrap(),
            [
                (inside, "Inside"),
                (outside.clone(), "OneDrive"),
                (outside.clone(), "Duplicate"),
                (commercial.clone(), "OneDrive Commercial"),
                (temp.path().to_path_buf(), "Ancestor"),
            ],
        );
        assert_eq!(roots.len(), 3);
        assert_eq!(roots[1].path, canonicalize(&outside).unwrap());
        assert_eq!(roots[2].path, canonicalize(&commercial).unwrap());
    }
}
