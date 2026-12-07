use super::{image, probe, refresh_for, register, unregister};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
};

pub fn command_line(args: &[OsString]) -> Option<Result<(), String>> {
    command_line_for(args, image())
}

pub fn command_line_for(
    args: &[OsString],
    image: Result<PathBuf, String>,
) -> Option<Result<(), String>> {
    let command = args.first()?.to_str()?;
    if !matches!(
        command,
        "--register-system-integration"
            | "--unregister-system-integration"
            | "--probe-system-integration"
    ) {
        return None;
    }
    Some((|| {
        let image = image?;
        let root = image.parent().ok_or("Missing Atd install directory.")?;
        match (command, &args[1..]) {
            ("--register-system-integration", [base, tail @ ..]) if tail.len() <= 1 => {
                register(root, &image, Path::new(base), tail.first().map(Path::new))
            }
            ("--register-system-integration", []) => refresh_for(root, &image),
            ("--unregister-system-integration", []) => unregister(root, &image),
            ("--probe-system-integration", []) => probe(root),
            _ => Err("Invalid system integration command arguments.".into()),
        }
    })())
}
