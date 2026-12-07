use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Seek},
    path::{Path, PathBuf},
};
use zip::ZipArchive;
type Tree = BTreeMap<PathBuf, Option<(u64, [u8; 32])>>;
fn fingerprint(mut reader: impl Read) -> io::Result<(u64, [u8; 32])> {
    let mut digest = Sha256::new();
    let size = io::copy(&mut reader, &mut digest)?;
    Ok((size, digest.finalize().into()))
}
fn image<R: Read + Seek>(source: R) -> io::Result<Tree> {
    let mut zip = ZipArchive::new(source)?;
    let mut tree = Tree::new();
    let mut spec = None;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name();
        if name.ends_with(".nuspec") {
            if spec.replace(fingerprint(&mut entry)?).is_some() {
                return Err(io::Error::other("Ambiguous signed manifest."));
            }
            continue;
        }
        let Some((_, name)) = name.strip_prefix("lib/").and_then(|s| s.split_once('/')) else {
            continue;
        };
        if name == "Squirrel.exe" || name.ends_with("_ExecutionStub.exe") {
            continue;
        }
        let path = PathBuf::from(name);
        for p in path
            .ancestors()
            .skip(1)
            .filter(|p| !p.as_os_str().is_empty())
        {
            if tree.entry(p.into()).or_default().is_some() {
                return Err(io::Error::other("Ambiguous signed install tree."));
            }
        }
        if tree.insert(path, Some(fingerprint(&mut entry)?)).is_some() {
            return Err(io::Error::other("Duplicate signed installed file."));
        }
    }
    let spec = spec.ok_or_else(|| io::Error::other("Missing signed manifest."))?;
    tree.entry("sq.version".into()).or_insert(Some(spec));
    Ok(tree)
}
fn observe<D>(
    root: &Path,
    prefix: &Path,
    images: &[Tree],
    seen: &mut Tree,
    directory: &impl Fn(&Path) -> Result<D, String>,
    file: &impl Fn(&Path) -> Result<File, String>,
) -> Result<(), String> {
    let dir = root.join(prefix);
    let _held = directory(&dir)?;
    for item in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        let name = prefix.join(item.file_name());
        let is_dir = item.file_type().map_err(|e| e.to_string())?.is_dir();
        let path = item.path();
        if !images.iter().any(|image| {
            image
                .get(&name)
                .is_some_and(|entry| entry.is_none() == is_dir)
        }) {
            return Err(format!(
                "Unknown member of interrupted update tree: {name:?}"
            ));
        }
        let value = if is_dir {
            observe(root, &name, images, seen, directory, file)?;
            None
        } else {
            let mut held = file(&path)?;
            let size = held.metadata().map_err(|e| e.to_string())?.len();
            if !images.iter().any(|image| {
                image
                    .get(&name)
                    .and_then(|e| *e)
                    .is_some_and(|(len, _)| len == size)
            }) {
                return Err(format!(
                    "Incorrect interrupted update member size: {name:?}"
                ));
            }
            Some(fingerprint(&mut held).map_err(|e| e.to_string())?)
        };
        if seen.insert(name, value).is_some() {
            return Err("Duplicate interrupted update member.".into());
        }
    }
    Ok(())
}
fn verify_images<D>(
    dirs: &[PathBuf],
    mut images: Vec<Tree>,
    directory: impl Fn(&Path) -> Result<D, String>,
    file: impl Fn(&Path) -> Result<File, String>,
) -> Result<(), String> {
    for dir in dirs {
        let mut seen = Tree::new();
        observe(dir, Path::new(""), &images, &mut seen, &directory, &file)?;
        if seen.is_empty() {
            continue;
        }
        let i = images.iter().position(|image| *image == seen).ok_or(
            "The retained SDK directory does not exactly match one complete signed version.",
        )?;
        images.swap_remove(i);
    }
    Ok(())
}
#[cfg(windows)]
pub(super) fn verify(
    dirs: &[PathBuf],
    previous: super::bundle_view::Bundle<'_>,
    pending: Option<&File>,
) -> Result<(), String> {
    if dirs.is_empty() {
        return Ok(());
    }
    let mut images = vec![image(previous).map_err(|e| e.to_string())?];
    if let Some(full) = pending {
        images.push(image(full).map_err(|e| e.to_string())?);
    }
    verify_images(
        dirs,
        images,
        |p| {
            let held = super::physical::directory(p)?;
            super::interrupted::streams(p)?;
            Ok(held)
        },
        super::lost_current::checked,
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    fn fixture(root: &Path, version: &str) -> Tree {
        fs::create_dir_all(root.join("resources")).unwrap();
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, content) in [
            ("Atd.nuspec", "legacy"),
            ("lib/net45/sq.version", version),
            ("lib/net45/Atd.exe", version),
            ("lib/net45/Squirrel.exe", "root tool"),
            ("lib/net45/Atd_ExecutionStub.exe", "root stub"),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        for i in 0..70 {
            zip.start_file(
                format!("lib/net45/resources/{i}"),
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
            zip.write_all(&[i]).unwrap();
            fs::write(root.join(format!("resources/{i}")), [i]).unwrap();
        }
        fs::write(root.join("sq.version"), version).unwrap();
        fs::write(root.join("Atd.exe"), version).unwrap();
        image(zip.finish().unwrap()).unwrap()
    }
    #[test]
    fn first_rename_preserves_complete_old_and_new_trees_but_never_a_mixture() {
        let temp = tempfile::tempdir().unwrap();
        let old = temp.path().join("old");
        let new = temp.path().join("new");
        let authority = vec![fixture(&old, "old"), fixture(&new, "new")];
        let open = |p: &Path| File::open(p).map_err(|e| e.to_string());
        let run = || {
            verify_images(
                &[old.clone(), new.clone()],
                authority.clone(),
                |_| Ok(()),
                open,
            )
        };
        assert!(run().is_ok());
        assert!(
            verify_images(
                std::slice::from_ref(&old),
                authority.clone(),
                |_| Ok(()),
                open
            )
            .is_ok()
        );
        fs::write(old.join("Atd.exe"), "new").unwrap();
        assert!(run().is_err());
        fs::write(old.join("Atd.exe"), "old").unwrap();
        fs::write(new.join("foreign"), "keep").unwrap();
        assert!(run().is_err());
        fs::remove_file(new.join("foreign")).unwrap();
        fs::remove_file(new.join("resources/6")).unwrap();
        assert!(run().is_err());
    }
}
