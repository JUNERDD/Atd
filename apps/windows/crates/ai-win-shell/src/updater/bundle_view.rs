use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
};

const MARKER: [u8; 32] = [
    0x94, 0xf0, 0xb1, 0x7b, 0x68, 0x93, 0xe0, 0x29, 0x37, 0xeb, 0x34, 0xef, 0x53, 0xaa, 0xe7, 0xd4,
    0x2b, 0x54, 0xf5, 0x70, 0x7e, 0xf5, 0xd6, 0xf5, 0x78, 0x54, 0x98, 0x3e, 0x5e, 0x94, 0xed, 0x7d,
];
#[derive(Clone)]
pub(super) struct Bundle<'a> {
    file: &'a File,
    start: u64,
    length: u64,
    position: u64,
}
impl<'a> Bundle<'a> {
    /// Velopack SetupBundle 1.2.161 stores two LE Int64s immediately before this marker.
    pub(super) fn from_setup(mut file: &'a File) -> io::Result<Self> {
        file.rewind()?;
        let size = file.metadata()?.len();
        let mut window = vec![0; 65536 + 47];
        let mut carry = 0;
        loop {
            let n = file.read(&mut window[carry..])?;
            if n == 0 {
                break;
            }
            let chunk = &window[..carry + n];
            if let Some(pos) = chunk.windows(MARKER.len()).position(|s| s == MARKER) {
                let mut header = chunk
                    .get(pos.checked_sub(16).ok_or_else(bad)?..pos)
                    .ok_or_else(bad)?;
                let mut field = [0; 8];
                header.read_exact(&mut field)?;
                let start = u64::from_le_bytes(field);
                header.read_exact(&mut field)?;
                let length = u64::from_le_bytes(field);
                if length == 0
                    || length >= super::policy::LIMIT
                    || start == 0
                    || start.checked_add(length).is_none_or(|e| e > size)
                {
                    return Err(bad());
                }
                return Ok(Self {
                    file,
                    start,
                    length,
                    position: 0,
                });
            }
            let used = chunk.len();
            carry = used.min(47);
            window.copy_within(used - carry..used, 0);
        }
        Err(bad())
    }
}
fn bad() -> io::Error {
    io::Error::other("Invalid Velopack Setup bundle header.")
}
impl Read for Bundle<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let available = self
            .length
            .saturating_sub(self.position)
            .min(buf.len() as u64) as usize;
        if available == 0 {
            return Ok(0);
        }
        self.file
            .seek(SeekFrom::Start(self.start + self.position))?;
        let n = self.file.read(&mut buf[..available])?;
        self.position += n as u64;
        Ok(n)
    }
}
impl Seek for Bundle<'_> {
    fn seek(&mut self, at: SeekFrom) -> io::Result<u64> {
        let pos = match at {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::Current(d) => self.position.checked_add_signed(d),
            SeekFrom::End(d) => self.length.checked_add_signed(d),
        }
        .ok_or_else(bad)?;
        if pos > self.length {
            return Err(bad());
        }
        self.position = pos;
        Ok(pos)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn reads_only_the_signed_embedded_package_across_split_header() {
        let mut f = tempfile::tempfile().unwrap();
        f.write_all(&vec![42; 65500]).unwrap();
        f.write_all(&65548u64.to_le_bytes()).unwrap();
        f.write_all(&3u64.to_le_bytes()).unwrap();
        f.write_all(&MARKER).unwrap();
        f.write_all(b"ziptrailing-signature").unwrap();
        let mut b = Bundle::from_setup(&f).unwrap();
        let mut bytes = Vec::new();
        b.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"zip");
        assert!(b.seek(SeekFrom::Start(4)).is_err());
    }
}
