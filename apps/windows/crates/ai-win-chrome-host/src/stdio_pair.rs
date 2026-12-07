use std::io;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ClientOpener {
    Verified,
    ChromiumNamePair(i32),
}

pub(super) fn verify_openers(
    queries: [io::Result<u32>; 2],
    browser_pid: u32,
    vendor: &str,
    names_match: impl FnOnce() -> bool,
) -> io::Result<[ClientOpener; 2]> {
    if browser_pid == 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let [input, output] = queries;
    let openers = [opener(input, browser_pid)?, opener(output, browser_pid)?];
    if openers != [ClientOpener::Verified; 2]
        && (!matches!(vendor, "chrome" | "brave" | "arc") || !names_match())
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(openers)
}

fn opener(query: io::Result<u32>, browser_pid: u32) -> io::Result<ClientOpener> {
    match query {
        Ok(pid) if pid != 0 && pid == browser_pid => Ok(ClientOpener::Verified),
        Ok(_) => Err(io::ErrorKind::PermissionDenied.into()),
        // The PID API documents server-end handles. ERROR_INVALID_FUNCTION and
        // ERROR_NOT_SUPPORTED can qualify for the separate Chromium name-pair check.
        Err(error) => match error.raw_os_error() {
            Some(code @ (1 | 50)) => Ok(ClientOpener::ChromiumNamePair(code)),
            _ => Err(error),
        },
    }
}

pub(super) fn matches(input: &[u16], output: &[u16]) -> bool {
    let Some(input) = token(input, r"\chrome.nativeMessaging.in.") else {
        return false;
    };
    token(output, r"\chrome.nativeMessaging.out.") == Some(input)
}

fn token<'a>(name: &'a [u16], prefix: &str) -> Option<&'a [u16]> {
    let (actual, token) = name.split_at_checked(prefix.len())?;
    if !actual.iter().copied().eq(prefix.bytes().map(u16::from))
        || !(1..=16).contains(&token.len())
        || (token.len() > 1 && token[0] == u16::from(b'0'))
        || !token.iter().all(|&unit| {
            u8::try_from(unit).is_ok_and(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        })
    {
        return None;
    }
    Some(token)
}

#[cfg(test)]
mod tests {
    use super::*;

    const IN: &str = r"\chrome.nativeMessaging.in.123abc";
    const OUT: &str = r"\chrome.nativeMessaging.out.123abc";

    fn names(input: &str, output: &str) -> bool {
        matches(
            &input.encode_utf16().collect::<Vec<_>>(),
            &output.encode_utf16().collect::<Vec<_>>(),
        )
    }

    #[test]
    fn accepts_only_the_exact_chromium_input_and_output_for_one_launch() {
        assert!(names(IN, OUT));
        assert!(names(
            r"\chrome.nativeMessaging.in.0",
            r"\chrome.nativeMessaging.out.0"
        ));
        assert!(names(
            r"\chrome.nativeMessaging.in.ffffffffffffffff",
            r"\chrome.nativeMessaging.out.ffffffffffffffff"
        ));
        assert!(!names(OUT, IN));
        assert!(!names("", OUT));
        assert!(!names(IN, ""));
        for suffix in [
            "",
            "123abd",
            "123ABC",
            "0123abc",
            "123abc ",
            "123abc\\tail",
            "fffffffffffffffff",
        ] {
            assert!(!names(
                IN,
                &format!(r"\chrome.nativeMessaging.out.{suffix}")
            ));
        }
    }

    #[test]
    fn requires_both_kernel_names_only_if_a_supported_pid_query_is_unavailable() {
        let unavailable = io::Error::from_raw_os_error;
        assert!(
            verify_openers(
                [Err(unavailable(1)), Err(unavailable(50))],
                0,
                "chrome",
                || true
            )
            .is_err()
        );
        assert_eq!(
            verify_openers([Ok(42), Ok(42)], 42, "edge", || panic!("no name reads")).unwrap(),
            [ClientOpener::Verified; 2]
        );
        for code in [1, 50] {
            assert_eq!(
                verify_openers([Ok(42), Err(unavailable(code))], 42, "chrome", || names(
                    IN, OUT
                ))
                .unwrap(),
                [ClientOpener::Verified, ClientOpener::ChromiumNamePair(code)],
            );
            assert!(
                verify_openers([Err(unavailable(code)), Ok(42)], 42, "arc", || names(
                    IN, ""
                ))
                .is_err()
            );
            assert!(
                verify_openers([Err(unavailable(code)), Ok(42)], 42, "edge", || names(
                    IN, OUT
                ))
                .is_err()
            );
        }
        assert!(
            verify_openers(
                [Err(unavailable(1)), Err(unavailable(50))],
                42,
                "brave",
                || { names(IN, OUT) }
            )
            .is_ok()
        );
        for rejected in [Ok(0), Ok(43), Err(unavailable(5)), Err(unavailable(87))] {
            assert!(
                verify_openers([Err(unavailable(50)), rejected], 42, "chrome", || {
                    panic!("a mismatch or other error must be final")
                })
                .is_err()
            );
        }
    }
}
