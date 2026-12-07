use std::{ffi::OsString, fmt::Write};

pub const BROKER_ENV: &str = "ATD_WINDOWS_SANDBOX_BROKER";
pub const BROKER_EXE: &str = "atd-sandbox-helper.exe";

pub fn pipe_name(random: [u8; 16]) -> String {
    let mut name = String::from(r"\\.\pipe\atd-sandbox-broker-");
    for byte in random {
        write!(name, "{byte:02x}").expect("writing to a String cannot fail");
    }
    name
}

pub fn broker_args(pid: u32, created: u64, pipe: &str) -> [OsString; 7] {
    [
        "broker".into(),
        "--service-pid".into(),
        pid.to_string().into(),
        "--service-created".into(),
        created.to_string().into(),
        "--pipe".into(),
        pipe.into(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broker_launch_uses_lowercase_random_hex_and_decimal_filetime() {
        let pipe = pipe_name([
            0x00, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0xff, 0x01, 0x23, 0x45, 0x67,
            0x89, 0xab,
        ]);
        assert_eq!(
            pipe,
            r"\\.\pipe\atd-sandbox-broker-00123456789abcdef0ff0123456789ab"
        );
        assert_eq!(
            broker_args(2301, 134_411_947_681_735_744, &pipe),
            [
                "broker",
                "--service-pid",
                "2301",
                "--service-created",
                "134411947681735744",
                "--pipe",
                &pipe,
            ]
            .map(OsString::from)
        );
    }
}
