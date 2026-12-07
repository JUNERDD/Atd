//! Length-prefixed IPC framing with `ErrorKind::Interrupted` retries, zero/oversized header
//! rejection before allocation, and 64 KiB chunked buffer growth.

use std::io::{self, ErrorKind, Read, Write};

const READ_CHUNK: usize = 65_536;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Framing {
    LittleEndian { limit: u32 },
    BigEndian { limit: u32 },
}

impl Framing {
    pub const fn limit(self) -> u32 {
        match self {
            Self::BigEndian { limit } | Self::LittleEndian { limit } => limit,
        }
    }

    fn check_length(self, length: u32) -> io::Result<usize> {
        if length == 0 || length > self.limit() {
            Err(io::Error::new(
                ErrorKind::InvalidData,
                "invalid frame length",
            ))
        } else {
            Ok(length as usize)
        }
    }

    pub fn decode_header(self, header: [u8; 4]) -> io::Result<usize> {
        self.check_length(match self {
            Self::BigEndian { .. } => u32::from_be_bytes(header),
            Self::LittleEndian { .. } => u32::from_le_bytes(header),
        })
    }

    pub fn encode_header(self, body_len: usize) -> io::Result<[u8; 4]> {
        let length = u32::try_from(body_len)
            .map_err(|_| io::Error::new(ErrorKind::InvalidData, "frame length exceeds u32"))?;
        self.check_length(length)?;
        Ok(match self {
            Self::BigEndian { .. } => length.to_be_bytes(),
            Self::LittleEndian { .. } => length.to_le_bytes(),
        })
    }

    /// Encodes `body` into a single length-prefixed frame buffer after validating `1..=limit`.
    pub fn encode(self, body: &[u8]) -> io::Result<Vec<u8>> {
        let header = self.encode_header(body.len())?;
        let mut frame = Vec::with_capacity(4 + body.len());
        frame.extend_from_slice(&header);
        frame.extend_from_slice(body);
        Ok(frame)
    }

    /// Returns `Ok(None)` only on clean EOF before the first header byte. Rejects `0` or `> limit`
    /// before allocating the body buffer, retries `ErrorKind::Interrupted`, and grows in 64 KiB chunks.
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
        read_exact_retry(&mut input, &mut header[1..], "incomplete frame header")?;
        let length = self.decode_header(header)?;
        let mut body = Vec::with_capacity(length.min(READ_CHUNK));
        while body.len() < length {
            let start = body.len();
            let step = (length - start).min(READ_CHUNK);
            body.resize(start + step, 0);
            read_exact_retry(
                &mut input,
                &mut body[start..start + step],
                "incomplete frame body",
            )?;
        }
        Ok(Some(body))
    }

    /// Validates `body.len()` in `1..=limit` and writes the header + payload, retrying `ErrorKind::Interrupted`.
    pub fn write(self, mut output: impl Write, body: &[u8]) -> io::Result<()> {
        let header = self.encode_header(body.len())?;
        write_all_retry(&mut output, &header)?;
        write_all_retry(&mut output, body)
    }
}

fn read_exact_retry(
    input: &mut impl Read,
    mut buf: &mut [u8],
    eof_message: &'static str,
) -> io::Result<()> {
    while !buf.is_empty() {
        match input.read(buf) {
            Ok(0) => return Err(io::Error::new(ErrorKind::UnexpectedEof, eof_message)),
            Ok(n) => buf = &mut buf[n..],
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn write_all_retry(output: &mut impl Write, mut buf: &[u8]) -> io::Result<()> {
    while !buf.is_empty() {
        match output.write(buf) {
            Ok(0) => {
                return Err(io::Error::new(
                    ErrorKind::WriteZero,
                    "failed to write whole frame",
                ));
            }
            Ok(n) => buf = &buf[n..],
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// Bounded incremental accumulator for non-blocking byte streams (such as `PIPE_NOWAIT` activation pipes).
#[derive(Debug)]
pub struct IncrementalFrame {
    framing: Framing,
    buffer: Vec<u8>,
}

impl IncrementalFrame {
    pub const fn new(framing: Framing) -> Self {
        Self {
            framing,
            buffer: Vec::new(),
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Option<Result<&[u8], &'static str>> {
        let max = self.framing.limit() as usize;
        if self.buffer.len().saturating_add(bytes.len()) > max.saturating_add(4) {
            return Some(Err("Oversized frame."));
        }
        self.buffer.extend_from_slice(bytes);
        let header: [u8; 4] = self.buffer.get(..4)?.try_into().ok()?;
        let Ok(length) = self.framing.decode_header(header) else {
            return Some(Err("Invalid frame length."));
        };
        if self.buffer.len() > length + 4 {
            return Some(Err("Trailing bytes after frame."));
        }
        if self.buffer.len() < length + 4 {
            return None;
        }
        Some(Ok(&self.buffer[4..]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PIPE: Framing = Framing::LittleEndian { limit: 64 };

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
    fn rejects_bad_lengths_and_truncation_without_oversized_allocation() {
        const SMALL: Framing = Framing::LittleEndian { limit: 4 };
        for length in [0u32, 5, u32::MAX] {
            assert_eq!(
                SMALL
                    .read(length.to_le_bytes().as_slice())
                    .unwrap_err()
                    .kind(),
                ErrorKind::InvalidData
            );
        }
        for wire in [&[1u8, 0][..], &[2, 0, 0, 0, 1]] {
            assert_eq!(
                SMALL.read(wire).unwrap_err().kind(),
                ErrorKind::UnexpectedEof
            );
        }
        let mut output = Vec::new();
        assert!(SMALL.write(&mut output, b"large").is_err());
        assert!(output.is_empty());

        let huge_limit = Framing::BigEndian {
            limit: 64 * 1024 * 1024,
        };
        let truncated_huge = (64_u32 * 1024 * 1024).to_be_bytes();
        assert_eq!(
            huge_limit
                .read(truncated_huge.as_slice())
                .unwrap_err()
                .kind(),
            ErrorKind::UnexpectedEof
        );
    }

    #[test]
    fn retries_interrupted_reads_and_writes() {
        struct Interrupted<'a> {
            data: &'a [u8],
            pos: usize,
            flip: bool,
        }
        impl Read for Interrupted<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                self.flip = !self.flip;
                if self.flip {
                    return Err(io::Error::from(ErrorKind::Interrupted));
                }
                let n = buf.len().min(2).min(self.data.len() - self.pos);
                buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
                self.pos += n;
                Ok(n)
            }
        }
        struct InterruptedWriter {
            out: Vec<u8>,
            flip: bool,
        }
        impl Write for InterruptedWriter {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                self.flip = !self.flip;
                if self.flip {
                    return Err(io::Error::from(ErrorKind::Interrupted));
                }
                let n = buf.len().min(2);
                self.out.extend_from_slice(&buf[..n]);
                Ok(n)
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let mut writer = InterruptedWriter {
            out: Vec::new(),
            flip: false,
        };
        PIPE.write(&mut writer, b"hello-frame").unwrap();
        let mut reader = Interrupted {
            data: &writer.out,
            pos: 0,
            flip: false,
        };
        assert_eq!(
            PIPE.read(&mut reader).unwrap().as_deref(),
            Some(&b"hello-frame"[..])
        );
        assert!(PIPE.read(&mut reader).unwrap().is_none());
    }
}
