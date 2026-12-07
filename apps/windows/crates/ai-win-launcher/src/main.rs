use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{self, Command},
};

struct Launch {
    profile: &'static str,
    node: PathBuf,
    cli: PathBuf,
}

fn strip_verbatim_drive(path: PathBuf) -> PathBuf {
    if let Some(raw) = path.to_str() {
        let bytes = raw.as_bytes();
        if bytes.len() >= 7
            && &bytes[..4] == br"\\?\"
            && bytes[4].is_ascii_alphabetic()
            && bytes[5] == b':'
            && bytes[6] == b'\\'
        {
            return PathBuf::from(&raw[4..]);
        }
        return path;
    }
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};

        let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        if wide.len() >= 7
            && wide[0] == u16::from(b'\\')
            && wide[1] == u16::from(b'\\')
            && wide[2] == u16::from(b'?')
            && wide[3] == u16::from(b'\\')
            && u8::try_from(wide[4]).is_ok_and(|byte| byte.is_ascii_alphabetic())
            && wide[5] == u16::from(b':')
            && wide[6] == u16::from(b'\\')
        {
            return PathBuf::from(OsString::from_wide(&wide[4..]));
        }
    }
    path
}

fn normalize_exe(exe: PathBuf) -> PathBuf {
    let resolved = fs::canonicalize(&exe).unwrap_or(exe);
    strip_verbatim_drive(resolved)
}

fn resolve(exe: &Path, checkout: Option<&Path>) -> Result<Launch, String> {
    if let Some(root) = checkout {
        return Ok(Launch {
            profile: "development",
            node: "node.exe".into(),
            cli: root.join("apps/agent-service/dist/plugin-cli.js"),
        });
    }
    let resources = exe
        .parent()
        .and_then(Path::parent)
        .ok_or("Invalid installed launcher layout")?
        .join("resources");
    Ok(Launch {
        profile: "installed",
        node: resources.join("node/node.exe"),
        cli: resources.join("agent-service/dist/plugin-cli.js"),
    })
}

fn run() -> Result<i32, String> {
    let exe = normalize_exe(env::current_exe().map_err(|e| e.to_string())?);
    // A release launcher must never carry or depend on the developer's checkout path.
    #[cfg(debug_assertions)]
    let checkout = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(4);
    #[cfg(not(debug_assertions))]
    let checkout = None;
    let launch = resolve(&exe, checkout)?;
    if !launch.cli.is_file() {
        return Err(format!(
            "Missing {}. Build the agent service first.",
            launch.cli.display()
        ));
    }
    Command::new(launch.node)
        .arg(launch.cli)
        .args(env::args_os().skip(1))
        .env("ATD_CLI_PROFILE", launch.profile)
        .status()
        .map(|s| s.code().unwrap_or(1))
        .map_err(|e| e.to_string())
}

fn main() {
    process::exit(run().unwrap_or_else(|e| {
        eprintln!("atd: {e}");
        3
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_profiles_use_plugin_only_cli() {
        let exe = Path::new("Atd/bin/atd.exe");
        let prod = resolve(exe, None).unwrap();
        assert_eq!(prod.node, Path::new("Atd/resources/node/node.exe"));
        assert_eq!(
            prod.cli,
            Path::new("Atd/resources/agent-service/dist/plugin-cli.js")
        );
        let dev = resolve(exe, Some(Path::new("checkout"))).unwrap();
        assert_eq!(dev.profile, "development");
        assert_eq!(
            dev.cli,
            Path::new("checkout/apps/agent-service/dist/plugin-cli.js")
        );
    }

    #[test]
    fn strip_verbatim_drive_normalizes_drive_paths_only() {
        assert_eq!(
            strip_verbatim_drive(PathBuf::from(r"\\?\C:\Atd\bin\atd.exe")),
            PathBuf::from(r"C:\Atd\bin\atd.exe")
        );
        assert_eq!(
            strip_verbatim_drive(PathBuf::from(r"\\?\d:\")),
            PathBuf::from(r"d:\")
        );
        let unc = PathBuf::from(r"\\?\UNC\server\share\Atd\bin\atd.exe");
        assert_eq!(strip_verbatim_drive(unc.clone()), unc);
        let bare = PathBuf::from(r"\\?\C:");
        assert_eq!(strip_verbatim_drive(bare.clone()), bare);
    }
}
