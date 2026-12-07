use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read, Seek, Write},
};
use zip::read::ZipFile;

/// The expected digest comes only from the already-authenticated, held package.
#[derive(Debug)]
pub struct Member {
    size: u64,
    sha256: [u8; 32],
}

impl Member {
    pub fn updater<R: Read + Seek>(file: R, output: &mut impl Write) -> io::Result<Self> {
        Self::product(file, "Squirrel.exe", output)
    }
    pub(super) fn product<R: Read + Seek>(
        file: R,
        product: &str,
        output: &mut impl Write,
    ) -> io::Result<Self> {
        let mut zip = zip::ZipArchive::new(file)?;
        let mut names = zip.file_names().filter(|s| {
            s.strip_prefix("lib/")
                .and_then(|p| p.split_once('/'))
                .is_some_and(|(_, p)| p.eq_ignore_ascii_case(product))
        });
        let name = names
            .next()
            .ok_or_else(|| io::Error::other("Missing product member."))?
            .to_owned();
        if names.next().is_some() {
            return Err(io::Error::other("Ambiguous product member."));
        }
        drop(names);
        Self::extract(&mut zip.by_name(&name)?, output)
    }
    pub fn extract<R: Read>(
        entry: &mut ZipFile<'_, R>,
        output: &mut impl Write,
    ) -> io::Result<Self> {
        let mut digest = Sha256::new();
        let mut size = 0u64;
        let mut buffer = [0; 65536];
        loop {
            let n = entry.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            size += n as u64;
            if size > entry.size() {
                return Err(io::Error::other("Oversize product member."));
            }
            digest.update(&buffer[..n]);
            output.write_all(&buffer[..n])?;
        }
        if size != entry.size() {
            return Err(io::Error::other("Incomplete product member."));
        }
        Ok(Self {
            size,
            sha256: digest.finalize().into(),
        })
    }

    pub fn verify(&self, held: &mut File) -> io::Result<()> {
        let mismatch =
            || io::Error::other("Extracted product differs from the authenticated package member.");
        if held.metadata()?.len() != self.size {
            return Err(mismatch());
        }
        held.rewind()?;
        let mut digest = Sha256::new();
        let size = io::copy(held, &mut digest)?;
        held.rewind()?;
        if size != self.size || <[u8; 32]>::from(digest.finalize()) != self.sha256 {
            return Err(mismatch());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[test]
    fn verified_zip_member_is_the_authority_before_and_after_persist() {
        let dir = tempfile::tempdir().unwrap();
        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        archive
            .start_file("lib/net45/Squirrel.exe", SimpleFileOptions::default())
            .unwrap();
        archive.write_all(b"original update tool").unwrap();
        let mut temp = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
        let member = Member::updater(archive.finish().unwrap(), &mut temp).unwrap();
        member.verify(temp.as_file_mut()).unwrap();
        let target = dir.path().join("Update.exe");
        std::fs::write(temp.path(), b"replaced update tool").unwrap();
        temp.persist(&target).unwrap();
        assert!(member.verify(&mut File::open(&target).unwrap()).is_err());
        std::fs::write(&target, b"short").unwrap();
        assert!(member.verify(&mut File::open(&target).unwrap()).is_err());
    }
}
