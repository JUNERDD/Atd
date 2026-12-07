use crate::k2::{K2InboundFrame, K2OutboundFrame};
use ai_win_core::framing::Framing;
use serde_json::{Value, json};
use std::io::{self, Read, Write};

pub const TO_CHROME: usize = 1_048_576;
pub const FROM_CHROME: usize = 64 * 1024 * 1024;
const CHUNK_THRESHOLD: usize = 900_000;
const CHUNK_SIZE: usize = 400_000;
const CHUNK_GROUP_UNITS: usize = 32 * 1024 * 1024;

fn k2_framing(max: usize) -> io::Result<Framing> {
    let limit = u32::try_from(max)
        .ok()
        .filter(|&n| n > 0)
        .ok_or_else(|| invalid("invalid K2 frame length"))?;
    Ok(Framing::LittleEndian { limit })
}

pub fn read(stream: &mut impl Read, max: usize) -> io::Result<Option<Vec<u8>>> {
    let Some(body) = k2_framing(max)?.read(stream)? else {
        return Ok(None);
    };
    std::str::from_utf8(&body).map_err(|_| invalid("invalid K2 UTF-8"))?;
    Ok(Some(body))
}

pub fn write(stream: &mut impl Write, body: &[u8], max: usize) -> io::Result<()> {
    k2_framing(max)?.write(stream, body)
}

pub fn decode(body: &[u8]) -> io::Result<Value> {
    let frame = serde_json::from_slice::<Value>(body)?;
    if frame["v"] != 1 || frame["t"].as_str().is_none() {
        return Err(invalid("invalid K2 envelope"));
    }
    Ok(frame)
}

pub fn decode_inbound(body: &[u8]) -> io::Result<K2InboundFrame> {
    serde_json::from_slice(body).map_err(|_| invalid("invalid K2 inbound frame"))
}

pub fn send_outbound(
    stream: &mut impl Write,
    frame: &K2OutboundFrame,
    key: &str,
) -> io::Result<()> {
    send(stream, &frame.to_value(), key)
}

pub fn send(stream: &mut impl Write, frame: &Value, key: &str) -> io::Result<()> {
    let data = serde_json::to_string(frame)?;
    if data.len() <= CHUNK_THRESHOLD {
        return write(stream, data.as_bytes(), TO_CHROME);
    }
    if data.len() > FROM_CHROME {
        return Err(invalid("invalid K2 chunked frame length"));
    }
    // ChunkJoiner measures the serialized frame in JavaScript UTF-16 code units.
    // Refuse before sending seq=0 so it cannot retain a partial oversized group.
    if data.encode_utf16().take(CHUNK_GROUP_UNITS + 1).count() > CHUNK_GROUP_UNITS {
        return Err(invalid("invalid K2 chunked frame UTF-16 length"));
    }
    let mut start = 0;
    let mut seq = 0;
    while start < data.len() {
        let mut end = (start + CHUNK_SIZE).min(data.len());
        while !data.is_char_boundary(end) {
            end -= 1;
        }
        let chunk = json!({
            "v":1, "t":"chunk", "id":key, "seq":seq, "last":end == data.len(),
            "data":&data[start..end]
        });
        write(stream, &serde_json::to_vec(&chunk)?, TO_CHROME)?;
        start = end;
        seq += 1;
    }
    Ok(())
}

fn invalid(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, reason)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_and_partial_frames() {
        assert_eq!(read(&mut b"".as_slice(), TO_CHROME).unwrap(), None);
        for length in [0, TO_CHROME + 1, FROM_CHROME + 1] {
            assert_eq!(
                read(&mut (length as u32).to_le_bytes().as_slice(), TO_CHROME)
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::InvalidData
            );
        }
        assert_eq!(
            read(&mut [2, 0, 0, 0, b'{'].as_slice(), FROM_CHROME)
                .unwrap_err()
                .kind(),
            io::ErrorKind::UnexpectedEof
        );
        assert!(decode(br#"{"v":2,"t":"hello"}"#).is_err());
        let mut written = Vec::new();
        write(&mut written, b"{}", TO_CHROME).unwrap();
        assert_eq!(written, b"\x02\0\0\0{}");
    }

    #[test]
    fn chunks_reassemble_on_scalar_boundaries_and_fit_native_limit() {
        let frame = json!({"v":1,"t":"cdp","msg":"\\é🦉".repeat(200_000)});
        let mut written = Vec::new();
        send(&mut written, &frame, "sample").unwrap();
        let mut input = written.as_slice();
        let mut joined = String::new();
        for seq in 0.. {
            let chunk = decode(&read(&mut input, TO_CHROME).unwrap().unwrap()).unwrap();
            assert_eq!(chunk["seq"], seq);
            assert_eq!(chunk["id"], "sample");
            joined.push_str(chunk["data"].as_str().unwrap());
            if chunk["last"] == true {
                assert!(input.is_empty());
                break;
            }
        }
        assert_eq!(decode(joined.as_bytes()).unwrap(), frame);
    }

    #[test]
    fn chunk_group_accepts_exact_utf16_boundary_and_refuses_one_more_before_writing() {
        let overhead = serde_json::to_string(&json!({"v":1,"t":"data","value":""}))
            .unwrap()
            .encode_utf16()
            .count();
        let payload = format!("{}🦉é", "a".repeat(CHUNK_GROUP_UNITS - overhead - 3));
        let mut frame = json!({"v":1,"t":"data","value":payload});
        let mut wire = Vec::new();
        send(&mut wire, &frame, "boundary").unwrap();
        let mut input = wire.as_slice();
        let mut joined = String::new();
        for seq in 0.. {
            let body = read(&mut input, TO_CHROME).unwrap().unwrap();
            let chunk = decode(&body).unwrap();
            assert_eq!(chunk["seq"], seq);
            assert_eq!(chunk["id"], "boundary");
            joined.push_str(chunk["data"].as_str().unwrap());
            if chunk["last"] == true {
                assert!(input.is_empty());
                break;
            }
        }
        assert_eq!(joined.encode_utf16().count(), CHUNK_GROUP_UNITS);
        assert_eq!(decode(joined.as_bytes()).unwrap(), frame);
        frame["value"] = json!(format!("{payload}a"));
        let mut wire = Vec::new();
        assert_eq!(
            send(&mut wire, &frame, "boundary").unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert!(wire.is_empty());
    }
}
