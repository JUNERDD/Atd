//! Transport shared by the Windows computer driver and its client. These constants match
//! AIComputerDriverKit.DriverProtocolVersion and AICore.DriverFrameCodec on macOS.

use ai_win_core::framing::Framing;

pub const PROTOCOL_VERSION: u32 = 2;
pub const DRIVER_FRAMING: Framing = Framing::BigEndian {
    limit: 64 * 1024 * 1024,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::ErrorKind;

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
