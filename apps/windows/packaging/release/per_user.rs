use std::{io, path::Path};

pub fn writable_root(writable: bool) -> io::Result<()> {
    if writable {
        return Ok(());
    }
    Err(io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Atd per-user update requires a writable installation root.",
    ))
}

// The SDK moved current to backup before entering this function. Its caller
// removes the backup only after the whole transaction succeeds.
pub fn replace_current(
    current: &Path,
    staging: &Path,
    backup: &Path,
    rename: impl Fn(&Path, &Path, i32) -> io::Result<()>,
) -> io::Result<()> {
    if let Err(cutover) = rename(staging, current, 30) {
        rename(backup, current, 10).map_err(|restore| {
            io::Error::new(restore.kind(), format!(
                "Atd could not restore the previous installation from {backup:?} after {cutover}: {restore}"
            ))
        })?;
        return Err(io::Error::new(
            cutover.kind(),
            format!("Atd restored the previous current directory. Cutover failed: {cutover}"),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn unwritable_root_fails_with_permission_denied() {
        assert!(writable_root(true).is_ok());
        assert_eq!(
            writable_root(false).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
    }

    #[test]
    fn cutover_restores_previous_bytes_and_reports_the_failure() {
        let root = std::env::var_os("ATD_SDK_TEST_TEMP").unwrap();
        let root = Path::new(&root).join("recover");
        let current = root.join("current");
        let backup = root.join("backup");
        fs::create_dir_all(&backup).unwrap();
        fs::write(backup.join("identity"), b"previous").unwrap();
        let rename = |from: &Path, to: &Path, _| fs::rename(from, to);
        let error = replace_current(&current, &root.join("missing"), &backup, rename).unwrap_err();
        assert!(error.to_string().contains("Atd restored the previous"));
        assert_eq!(fs::read(current.join("identity")).unwrap(), b"previous");
    }

    #[test]
    fn failed_restore_leaves_the_backup_and_existing_directory_intact() {
        let root = std::env::var_os("ATD_SDK_TEST_TEMP").unwrap();
        let root = Path::new(&root).join("keep");
        let current = root.join("current");
        let backup = root.join("backup");
        for dir in [&current, &backup] {
            fs::create_dir_all(dir).unwrap();
            fs::write(
                dir.join("owner"),
                dir.file_name().unwrap().as_encoded_bytes(),
            )
            .unwrap();
        }
        let error = replace_current(&current, &root.join("missing"), &backup, |from, to, _| {
            fs::rename(from, to)
        })
        .unwrap_err();
        assert!(error.to_string().contains("could not restore"));
        assert_eq!(fs::read(backup.join("owner")).unwrap(), b"backup");
        assert_eq!(fs::read(current.join("owner")).unwrap(), b"current");
    }
}
