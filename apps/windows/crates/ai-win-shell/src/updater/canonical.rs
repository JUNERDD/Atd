// Velopack patch reconstructs a ZIP from the filesystem. Its enumeration order and ZIP
// metadata vary. Both publisher and client produce these exact installable bytes for MakeCat.
use super::policy::LIMIT;
use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};
use zip::{CompressionMethod, DateTime, ZipArchive, ZipWriter, write::SimpleFileOptions};

#[derive(Clone, Copy)]
enum Entry {
    Directory,
    File(usize),
}
type Entries = BTreeMap<String, Entry>;
fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

pub fn write(source: &Path, target: &Path) -> io::Result<()> {
    let input = File::open(source)?;
    if input.metadata()?.len() >= LIMIT {
        return Err(invalid("Release archive exceeds size limit."));
    }
    let out = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)?;
    let result = archive(&input, out).and_then(|f| {
        f.sync_all()?;
        if f.metadata()?.len() >= LIMIT {
            return Err(invalid("Canonical release archive exceeds size limit."));
        }
        Ok(())
    });
    if result.is_err() {
        let _ = std::fs::remove_file(target);
    }
    result
}

pub(super) fn archive(input: impl Read + Seek + Clone, out: File) -> io::Result<File> {
    let (mut zip, entries) = inspect(input)?;
    let mut writer = ZipWriter::new(out);
    let epoch = DateTime::from_date_and_time(1980, 1, 1, 0, 0, 0)
        .map_err(|_| invalid("Invalid ZIP epoch."))?;
    let options = SimpleFileOptions::default()
        .last_modified_time(epoch)
        .compression_method(CompressionMethod::Deflated)
        .compression_level(Some(6))
        .unix_permissions(0o644);
    let mut buf = vec![0; 65536];
    for (name, kind) in entries {
        match kind {
            Entry::Directory => {
                writer.add_directory(format!("{name}/"), options.unix_permissions(0o755))?
            }
            Entry::File(i) => {
                let mut entry = zip.by_index(i)?;
                writer.start_file(name, options)?;
                let mut left = entry.size();
                while left > 0 {
                    let n = left.min(buf.len() as u64) as usize;
                    entry.read_exact(&mut buf[..n])?;
                    writer.write_all(&buf[..n])?;
                    left -= n as u64;
                }
                if entry.read(&mut buf[..1])? != 0 {
                    return Err(invalid("Unexpected ZIP member length."));
                }
            }
        }
    }
    writer.finish().map_err(Into::into)
}

pub fn validate(input: &File) -> io::Result<()> {
    inspect(input).map(|_| ())
}

fn inspect<R: Read + Seek + Clone>(input: R) -> io::Result<(ZipArchive<R>, Entries)> {
    let zip = ZipArchive::new(input.clone())?;
    if zip.is_empty() || zip.len() > 200_000 || zip.offset() != 0 {
        return Err(invalid("Invalid ZIP size, prefix, or entry count."));
    }
    // ZipArchive indexes by name and collapses exact duplicate keys. Count the raw central
    // records as well. Each record has fixed header (46 bytes) and three length-prefixed tails.
    let mut reader = input;
    reader.seek(SeekFrom::Start(zip.central_directory_start()))?;
    for _ in 0..zip.len() {
        let mut header = [0; 46];
        reader.read_exact(&mut header)?;
        if &header[..4] != b"PK\x01\x02" {
            return Err(invalid("Invalid ZIP central directory."));
        }
        let tail = header[28..34]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|n| i64::from(u16::from_le_bytes(*n)))
            .sum();
        reader.seek(SeekFrom::Current(tail))?;
    }
    let mut end = [0; 4];
    reader.read_exact(&mut end)?;
    if end != *b"PK\x05\x06" && end != *b"PK\x06\x06" {
        return Err(invalid("Ambiguous or duplicate ZIP entries."));
    }
    let mut zip = zip;
    let mut entries = Entries::new();
    let mut aliases = BTreeMap::new();
    let mut total = 0u64;
    for index in 0..zip.len() {
        let entry = zip.by_index(index)?;
        let name = entry.name();
        if entry.is_symlink()
            || name.ends_with(".__symlink")
            || name.as_bytes() != entry.name_raw()
            || name.len() > 32767
            || entry.size() >= LIMIT
            || entry.encrypted()
            || (entry.is_dir() && entry.size() != 0)
        {
            return Err(invalid("Unsupported ZIP member."));
        }
        total = total
            .checked_add(entry.size())
            .ok_or_else(|| invalid("Oversize ZIP contents."))?;
        if total > 4 * 1024 * 1024 * 1024 {
            return Err(invalid("Oversize ZIP contents."));
        }
        let name = name.strip_suffix('/').unwrap_or(name);
        let mut prefix = String::new();
        let mut parts = name.split('/').peekable();
        while let Some(part) = parts.next() {
            validate_component(part)?;
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            let previous = aliases
                .entry(prefix.to_uppercase())
                .or_insert_with(|| prefix.clone());
            if previous != &prefix {
                return Err(invalid("ZIP contains case-equivalent Windows paths."));
            }
            let kind = if parts.peek().is_some() || entry.is_dir() {
                Entry::Directory
            } else {
                Entry::File(index)
            };
            if let Some(prior) = entries.insert(prefix.clone(), kind)
                && !matches!((prior, kind), (Entry::Directory, Entry::Directory))
            {
                return Err(invalid("ZIP file/directory collision."));
            }
        }
    }
    Ok((zip, entries))
}
fn validate_component(part: &str) -> io::Result<()> {
    let base = part
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end_matches(' ')
        .to_uppercase();
    let numbered = base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"))
        .is_some_and(|s| {
            matches!(
                s,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    if part.is_empty()
        || part.ends_with([' ', '.'])
        || part.encode_utf16().count() > 255
        || part
            .chars()
            .any(|c| c.is_control() || r#"\:*?"<>|"#.contains(c))
        || matches!(
            base.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        || numbered
    {
        return Err(invalid("Unsafe Windows ZIP path."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn make(path: &Path, entries: &[(&str, &[u8])]) {
        let mut zip = ZipWriter::new(File::create(path).unwrap());
        for (name, data) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    #[test]
    fn order_independent_but_every_payload_and_metadata_member_matters() {
        let root = tempfile::tempdir().unwrap();
        let input = root.path().join("source");
        let canon = |items: &[(&str, &[u8])], name: &str| {
            make(&input, items);
            let target = root.path().join(name);
            write(&input, &target).unwrap();
            std::fs::read(target).unwrap()
        };
        let a = canon(&[("Atd.nuspec", b"v1"), ("lib/app/Atd.exe", b"app")], "a");
        assert_eq!(
            a,
            canon(&[("lib/app/Atd.exe", b"app"), ("Atd.nuspec", b"v1")], "b")
        );
        assert_ne!(
            a,
            canon(&[("Atd.nuspec", b"v2"), ("lib/app/Atd.exe", b"app")], "c")
        );
        assert_ne!(
            a,
            canon(
                &[
                    ("Atd.nuspec", b"v1"),
                    ("lib/app/Atd.exe", b"app"),
                    ("extra", b"")
                ],
                "d"
            )
        );
    }
    #[test]
    fn rejects_windows_path_aliases_and_escape() {
        let root = tempfile::tempdir().unwrap();
        let input = root.path().join("source");
        for path in [
            "../escape",
            "lib/app/CON.txt",
            "lib/app/x:stream",
            "a/b. ",
            "A/b",
            "a//b",
            "a\\b",
            "a/b/c",
            "d.__symlink",
        ] {
            make(&input, &[("a/b", b"one"), (path, b"two")]);
            assert!(validate(&File::open(&input).unwrap()).is_err(), "{path}");
        }
    }
    #[test]
    fn rejects_exact_duplicate_central_names() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("input");
        make(&input, &[("fixture-one", b"one"), ("fixture-two", b"two")]);
        let mut bytes = std::fs::read(&input).unwrap();
        while let Some(at) = bytes.windows(11).position(|w| w == b"fixture-two") {
            bytes[at..at + 11].copy_from_slice(b"fixture-one");
        }
        std::fs::write(&input, bytes).unwrap();
        assert!(validate(&File::open(input).unwrap()).is_err());
    }
}
