use std::io;

use crate::policy::invalid;

pub(crate) const PREFIX: &str = r"\\.\pipe\atd-sandbox-broker-";
const START_GUARDIAN: &[u8; 4] = b"ATD\x01";
pub(crate) const REQUEST_LEN: usize = START_GUARDIAN.len() + 1 + 4 + 8 + 32;

pub(crate) struct Request<'a> {
    pub ipc: bool,
    pub wrapper_pid: u32,
    pub wrapper_created: u64,
    pub capsule: &'a str,
}

impl Request<'_> {
    pub(crate) fn encode(&self) -> [u8; REQUEST_LEN] {
        let mut bytes = [0; REQUEST_LEN];
        bytes[..4].copy_from_slice(START_GUARDIAN);
        bytes[4] = u8::from(self.ipc);
        bytes[5..9].copy_from_slice(&self.wrapper_pid.to_le_bytes());
        bytes[9..17].copy_from_slice(&self.wrapper_created.to_le_bytes());
        bytes[17..].copy_from_slice(self.capsule.as_bytes());
        bytes
    }

    pub(crate) fn decode(bytes: &[u8; REQUEST_LEN]) -> io::Result<Request<'_>> {
        let capsule = std::str::from_utf8(&bytes[17..]).map_err(io::Error::other)?;
        if &bytes[..4] != START_GUARDIAN || bytes[4] > 1 || !is_id(capsule) {
            return Err(invalid("invalid fixed v1 sandbox broker request"));
        }
        Ok(Request {
            ipc: bytes[4] == 1,
            wrapper_pid: u32::from_le_bytes(bytes[5..9].try_into().expect("fixed PID length")),
            wrapper_created: u64::from_le_bytes(
                bytes[9..17].try_into().expect("fixed FILETIME length"),
            ),
            capsule,
        })
    }
}

pub(crate) fn is_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn valid_pipe_name(name: &str) -> bool {
    name.strip_prefix(PREFIX).is_some_and(is_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broker_pipe_name_requires_the_frozen_local_prefix_and_lowercase_nonce() {
        let id = "9fa".repeat(10) + "12";
        assert!(valid_pipe_name(&format!("{PREFIX}{id}")));
        for invalid in [
            format!("{PREFIX}{}", id.to_uppercase()),
            format!("{PREFIX}short"),
            format!("{PREFIX}{id}0"),
            format!(r"\\server\pipe\atd-sandbox-broker-{id}"),
        ] {
            assert!(!valid_pipe_name(&invalid));
        }
    }

    #[test]
    fn v1_accepts_only_fixed_start_guardian_requests() {
        let request = Request {
            ipc: true,
            wrapper_pid: 4200,
            wrapper_created: 123_000_456_342,
            capsule: "0000000000000000000000000000b0b4",
        };
        let mut wire = request.encode();
        let decoded = Request::decode(&wire).unwrap();
        assert!(decoded.ipc);
        assert_eq!(decoded.wrapper_pid, request.wrapper_pid);
        assert_eq!(decoded.wrapper_created, request.wrapper_created);
        assert_eq!(decoded.capsule, request.capsule);
        for (index, bad_value) in [(3, 2), (4, 2), (REQUEST_LEN - 1, b'/')] {
            let original = wire[index];
            wire[index] = bad_value;
            assert!(Request::decode(&wire).is_err());
            wire[index] = original;
        }
    }
}
