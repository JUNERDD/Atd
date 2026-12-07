use ai_win_core::framing::Framing;
use serde::{Serialize, de::DeserializeOwned};
use std::io::{self, Read, Write};

pub const DRIVER_FRAMING: Framing = Framing::BigEndian {
    limit: 64 * 1024 * 1024,
};

pub fn read_frame<T: DeserializeOwned>(input: impl Read) -> io::Result<Option<T>> {
    DRIVER_FRAMING
        .read(input)?
        .map(|bytes| {
            serde_json::from_slice(&bytes)
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid driver JSON"))
        })
        .transpose()
}

pub fn write_frame(mut output: impl Write, packet: &impl Serialize) -> io::Result<()> {
    let body = serde_json::to_vec(packet).map_err(io::Error::other)?;
    DRIVER_FRAMING.write(&mut output, &body)?;
    output.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::ErrorKind;

    #[test]
    fn completed_frame_flushes_buffered_output() {
        let mut wire = Vec::new();
        let mut buffered = io::BufWriter::new(&mut wire);
        write_frame(&mut buffered, &true).unwrap();
        assert!(buffered.buffer().is_empty());
        assert_eq!(buffered.get_ref().as_slice(), b"\0\0\0\x04true");
    }

    #[test]
    fn driver_uses_network_byte_order_and_rejects_oversized_frames() {
        let mut output = Vec::new();
        DRIVER_FRAMING.write(&mut output, b"{}").unwrap();
        assert_eq!(output, b"\0\0\0\x02{}");
        assert_eq!(DRIVER_FRAMING.read(&output[..]).unwrap().unwrap(), b"{}");
        let too_large = (64_u32 * 1024 * 1024 + 1).to_be_bytes();
        assert_eq!(
            DRIVER_FRAMING.read(&too_large[..]).unwrap_err().kind(),
            ErrorKind::InvalidData
        );
    }
}
