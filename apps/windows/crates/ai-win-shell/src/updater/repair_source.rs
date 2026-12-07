use super::policy::{self, Asset};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read, Seek},
};
use zip::ZipArchive;

pub(super) fn original(mut source: impl Read + Seek) -> io::Result<(String, u64)> {
    source.rewind()?;
    let mut digest = Sha256::new();
    let size = io::copy(&mut source, &mut digest)?;
    Ok((format!("{:x}", digest.finalize()), size))
}

pub(super) fn cached(
    setup: impl Read + Seek + Clone,
    expected: &(String, u64),
    installed: &File,
    qualified: bool,
) -> io::Result<()> {
    let actual = original(installed)?;
    if actual == *expected {
        return Ok(());
    }
    if qualified {
        let canonical = super::canonical::archive(setup, tempfile::tempfile()?)?;
        if original(&canonical)? == actual {
            return Ok(());
        }
    }
    Err(io::Error::other(
        "Cached previous package differs from the signed Setup.",
    ))
}

/// The pre-existing uninstaller records the size of the extracted current tree in KiB.
/// Velopack extracts the nuspec as sq.version first, then overwrites it if lib contains one.
pub(super) fn manifest<R: Read + Seek>(source: R) -> io::Result<(String, u32)> {
    let mut zip = ZipArchive::new(source)?;
    let mut xml = None;
    let mut total = 0u64;
    let mut has_version = false;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        let name = entry.name();
        if entry.is_dir() {
            continue;
        }
        if name.ends_with(".nuspec") {
            if xml.is_some() || entry.size() > 256 * 1024 {
                return Err(io::Error::other("Ambiguous installer manifest."));
            }
            let mut text = String::new();
            entry.read_to_string(&mut text)?;
            xml = Some(text);
            continue;
        }
        if let Some((_, relative)) = name.strip_prefix("lib/").and_then(|s| s.split_once('/'))
            && relative != "Squirrel.exe"
            && !relative.ends_with("_ExecutionStub.exe")
        {
            total = total
                .checked_add(entry.size())
                .ok_or_else(|| io::Error::other("Invalid installed size."))?;
            has_version |= relative == "sq.version";
        }
    }
    let text = xml.ok_or_else(|| io::Error::other("Missing installer manifest."))?;
    if !has_version {
        total += text.len() as u64;
    }
    Ok((text, (total / 1024).min(u32::MAX as u64) as u32))
}
pub(super) fn pending(bytes: &[u8], previous: &str) -> Result<Asset, String> {
    let doc: serde_json::Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let map = doc.as_object().ok_or("Invalid pending update receipt.")?;
    let keys = ["PackageId", "Version", "Type", "FileName", "Size", "SHA256"];
    if map.len() != keys.len() || !keys.iter().all(|name| map.contains_key(*name)) {
        return Err("Unexpected pending update fields.".into());
    }
    let asset: Asset = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    asset.check()?;
    if asset.kind != "Full" || !policy::upgrade(previous, &asset.version)? {
        return Err("The pending update does not advance this installer.".into());
    }
    Ok(asset)
}
pub(super) fn scratch(name: &str) -> bool {
    name.strip_prefix("tmp_").is_some_and(|suffix| {
        suffix.len() == 16 && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    #[test]
    fn only_the_qualified_cache_can_hold_a_canonical_copy_of_the_signed_setup() {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("lib/net45/file", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"authentic").unwrap();
        let raw = zip.finish().unwrap().into_inner();
        let setup = Cursor::new(raw.as_slice());
        let expected = original(setup.clone()).unwrap();
        let mut installed = tempfile::tempfile().unwrap();
        installed.write_all(&raw).unwrap();
        assert!(cached(setup.clone(), &expected, &installed, false).is_ok());
        let mut canonical =
            super::super::canonical::archive(setup.clone(), tempfile::tempfile().unwrap()).unwrap();
        assert!(cached(setup.clone(), &expected, &canonical, true).is_ok());
        assert!(cached(setup.clone(), &expected, &canonical, false).is_err());
        canonical.rewind().unwrap();
        canonical.write_all(b"changed").unwrap();
        assert!(cached(setup, &expected, &canonical, true).is_err());
    }

    #[test]
    fn signed_setup_sizes_match_the_two_generations_of_sq_version() {
        for included in [false, true] {
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            for (name, length) in [
                ("Atd.nuspec", 700),
                ("lib/net45/Squirrel.exe", 3000),
                ("lib/net45/Atd_ExecutionStub.exe", 3000),
                ("lib/net45/Atd.exe", 1600),
                ("lib/net45/sq.version", 50),
            ] {
                if !included && name.ends_with("sq.version") {
                    continue;
                }
                zip.start_file(name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                zip.write_all(&vec![b'x'; length]).unwrap();
            }
            let (xml, kib) = manifest(zip.finish().unwrap()).unwrap();
            assert_eq!(xml.len(), 700);
            assert_eq!(kib, if included { 1 } else { 2 });
        }
    }
    #[test]
    fn recovery_receipt_allows_only_an_advancing_managed_full() {
        let mut doc = serde_json::json!({"PackageId":"Atd","Type":"Full","Version":"1.2.4","FileName":format!("Atd-1.2.4-win-{}-full.nupkg",policy::ARCH),"Size":15,"SHA256":"aa".repeat(32)});
        assert!(pending(&serde_json::to_vec(&doc).unwrap(), "1.2.3").is_ok());
        assert!(pending(&serde_json::to_vec(&doc).unwrap(), "1.2.4").is_err());
        doc["Other"] = true.into();
        assert!(pending(&serde_json::to_vec(&doc).unwrap(), "1.2.3").is_err());
        assert!(scratch("tmp_0123456789aBcDEf"));
        assert!(!scratch("tmp_0123456789aB/deF"));
        assert!(!scratch("foreign"));
    }
}
