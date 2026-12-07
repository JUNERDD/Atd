// Compare independently signed versions of the exact updater program. Preserve every byte
// (including resources and overlays) except the checksum, certificate directory and signature.
// Callers must verify the historical leaf and approved release profile separately.
use sha2::{Digest, Sha256};
use std::io::{self, Read, Seek, SeekFrom};
fn bad() -> io::Error {
    io::Error::other("Invalid signed updater PE layout.")
}
fn word(buf: &[u8], at: usize) -> io::Result<u16> {
    Ok(u16::from_le_bytes(
        buf.get(at..at + 2)
            .ok_or_else(bad)?
            .try_into()
            .map_err(|_| bad())?,
    ))
}
fn long(buf: &[u8], at: usize) -> io::Result<u32> {
    Ok(u32::from_le_bytes(
        buf.get(at..at + 4)
            .ok_or_else(bad)?
            .try_into()
            .map_err(|_| bad())?,
    ))
}

pub(super) fn digest(file: &mut (impl Read + Seek)) -> io::Result<String> {
    let length = file.seek(SeekFrom::End(0))?;
    if !(256..super::policy::LIMIT).contains(&length) {
        return Err(bad());
    }
    file.rewind()?;
    let mut dos = [0; 64];
    file.read_exact(&mut dos)?;
    let start = u64::from(long(&dos, 60)?);
    if &dos[..2] != b"MZ" || start < 64 {
        return Err(bad());
    }
    file.seek(SeekFrom::Start(start))?;
    let mut header = [0; 24 + 152];
    file.read_exact(&mut header)?;
    let machine = if super::policy::ARCH == "arm64" {
        0xaa64
    } else {
        0x8664
    };
    if &header[..4] != b"PE\0\0"
        || word(&header, 4)? != machine
        || word(&header, 20)? < 152
        || word(&header, 24)? != 0x20b
        || long(&header, 24 + 108)? < 5
    {
        return Err(bad());
    }
    let cert = u64::from(long(&header, 24 + 144)?);
    let size = u64::from(long(&header, 24 + 148)?);
    if cert < start + 24 + u64::from(word(&header, 20)?)
        || cert % 8 != 0
        || size < 16
        || cert + size != length
    {
        return Err(bad());
    }
    file.seek(SeekFrom::Start(cert))?;
    let mut win = [0; 8];
    file.read_exact(&mut win)?;
    let entry = u64::from(long(&win, 0)?);
    if entry < 10
        || entry.next_multiple_of(8) != size
        || word(&win, 4)? != 0x0200
        || word(&win, 6)? != 2
    {
        return Err(bad());
    }
    let mut der = [0; 2];
    file.read_exact(&mut der)?;
    if der[0] != 0x30 {
        return Err(bad());
    }
    let (header_size, payload) = if der[1] < 0x80 {
        (2, u64::from(der[1]))
    } else {
        let count = usize::from(der[1] & 0x7f);
        if !(1..=4).contains(&count) {
            return Err(bad());
        }
        let mut bytes = [0; 4];
        file.read_exact(&mut bytes[4 - count..])?;
        let n = u32::from_be_bytes(bytes);
        if bytes[4 - count] == 0 || n < 128 {
            return Err(bad());
        }
        (2 + count as u64, u64::from(n))
    };
    let consumed = 8 + header_size + payload;
    if consumed > entry || size - consumed > 7 {
        return Err(bad());
    }
    file.seek(SeekFrom::Start(cert + consumed))?;
    let mut padding = [0; 7];
    file.read_exact(&mut padding[..(size - consumed) as usize])?;
    if padding != [0; 7] {
        return Err(bad());
    }
    let checksum = start + 24 + 64;
    let security = start + 24 + 144;
    let mut hash = Sha256::new();
    for (start, end, zeros) in [
        (0, checksum, 4),
        (checksum + 4, security, 8),
        (security + 8, cert, 0),
    ] {
        file.seek(SeekFrom::Start(start))?;
        if io::copy(&mut file.take(end - start), &mut hash)? != end - start {
            return Err(bad());
        }
        hash.update(&[0; 8][..zeros]);
    }
    file.rewind()?;
    Ok(format!("{:x}", hash.finalize()))
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    fn certified() -> Vec<u8> {
        let mut pe = vec![0; 528];
        pe[..2].copy_from_slice(b"MZ");
        pe[60] = 64;
        pe[64..68].copy_from_slice(b"PE\0\0");
        let arch = if super::super::policy::ARCH == "arm64" {
            0xaa64u16
        } else {
            0x8664
        };
        pe[68..70].copy_from_slice(&arch.to_le_bytes());
        pe[84] = 240;
        pe[88..90].copy_from_slice(&0x20bu16.to_le_bytes());
        pe[196] = 16;
        pe[232..236].copy_from_slice(&512u32.to_le_bytes());
        pe[236] = 16;
        pe[512..520].copy_from_slice(&[16, 0, 0, 0, 0, 2, 2, 0]);
        pe[520] = 0x30;
        pe[521] = 6;
        pe
    }
    #[test]
    fn resigning_matches_but_different_code_and_appended_data_do_not() {
        let mut pe = certified();
        let expected = digest(&mut Cursor::new(&pe)).unwrap();
        pe[152] = 111;
        pe[523] = 73;
        assert_eq!(digest(&mut Cursor::new(&pe)).unwrap(), expected);
        pe[390] = 42;
        assert_ne!(digest(&mut Cursor::new(&pe)).unwrap(), expected);
        pe.push(0);
        assert!(digest(&mut Cursor::new(pe)).is_err());
        let mut pe = certified();
        pe[521] = 1;
        pe[527] = 22;
        assert!(digest(&mut Cursor::new(pe)).is_err());
    }
}
