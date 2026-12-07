//! Length-prefixed IPC. Each transport selects the byte order and size limit of its wire protocol.

use std::io::{self, ErrorKind, Read, Write};

#[derive(Debug, Clone, Copy)]
pub enum Framing {
    LittleEndian { limit: u32 },
    BigEndian { limit: u32 },
}

impl Framing {
    fn check_length(self, length: u32) -> io::Result<u32> {
        let limit = match self {
            Self::BigEndian { limit } | Self::LittleEndian { limit } => limit,
        };
        if length == 0 || length > limit {
            Err(io::Error::new(
                ErrorKind::InvalidData,
                "invalid frame length",
            ))
        } else {
            Ok(length)
        }
    }

    /// Returns None only at a frame boundary. A short header or body is a broken transport.
    pub fn read(self, mut input: impl Read) -> io::Result<Option<Vec<u8>>> {
        let mut header = [0u8; 4];
        loop {
            match input.read(&mut header[..1]) {
                Ok(0) => return Ok(None),
                Ok(_) => break,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
        input.read_exact(&mut header[1..])?;
        let length = self.check_length(match self {
            Self::BigEndian { .. } => u32::from_be_bytes(header),
            Self::LittleEndian { .. } => u32::from_le_bytes(header),
        })?;
        // Grow with the bytes actually received. A peer sending just a header cannot force a
        // maximum-size allocation.
        let mut body = Vec::new();
        input.take(u64::from(length)).read_to_end(&mut body)?;
        if body.len() != length as usize {
            return Err(io::Error::new(
                ErrorKind::UnexpectedEof,
                "incomplete frame body",
            ));
        }
        Ok(Some(body))
    }

    pub fn write(self, mut output: impl Write, body: &[u8]) -> io::Result<()> {
        let length = u32::try_from(body.len())
            .map_err(|_| io::Error::new(ErrorKind::InvalidData, "frame length exceeds u32"))?;
        self.check_length(length)?;
        let header = match self {
            Self::BigEndian { .. } => length.to_be_bytes(),
            Self::LittleEndian { .. } => length.to_le_bytes(),
        };
        output.write_all(&header)?;
        output.write_all(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PIPE: Framing = Framing::LittleEndian { limit: 4 };

    #[test]
    fn reads_successive_little_endian_frames_up_to_clean_eof() {
        let mut wire = Vec::new();
        PIPE.write(&mut wire, b"data").unwrap();
        PIPE.write(&mut wire, b"x").unwrap();
        assert_eq!(&wire[..4], &[4, 0, 0, 0]);
        let mut input = wire.as_slice();
        assert_eq!(
            PIPE.read(&mut input).unwrap().as_deref(),
            Some(&b"data"[..])
        );
        assert_eq!(PIPE.read(&mut input).unwrap().as_deref(), Some(&b"x"[..]));
        assert!(PIPE.read(&mut input).unwrap().is_none());
    }

    #[test]
    fn rejects_bad_lengths_and_truncation() {
        for length in [0u32, 5, u32::MAX] {
            assert_eq!(
                PIPE.read(length.to_le_bytes().as_slice())
                    .unwrap_err()
                    .kind(),
                ErrorKind::InvalidData
            );
        }
        for wire in [&[1u8, 0][..], &[2, 0, 0, 0, 1]] {
            assert_eq!(
                PIPE.read(wire).unwrap_err().kind(),
                ErrorKind::UnexpectedEof
            );
        }
        let mut output = Vec::new();
        assert!(PIPE.write(&mut output, b"large").is_err());
        assert!(output.is_empty());
    }
}
