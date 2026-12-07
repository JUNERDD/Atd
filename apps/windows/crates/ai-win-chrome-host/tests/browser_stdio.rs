#![cfg(windows)]

mod windows_fixture;

use ai_win_chrome_host::{
    browser_stdio::{BrowserStdio, ClientOpener},
    framing::{self, FROM_CHROME},
    identity::{self, HeldProcess},
    pipe,
};
use std::{
    fs::File,
    io::{self, Read, Write},
    os::windows::io::{AsRawHandle, BorrowedHandle},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const FIXTURE_VENDOR: &str = "chrome";
const FIXTURE_MODE: &str = "ATD_CHROME_STDIO_FIXTURE_CASE";
const WRONG_OPENER_PIPE: &str = "ATD_FIXTURE_OPENER_PIPE";
const COMMAND: &[u8] = br#"{"v":1,"t":"stdio.fixture"}"#;
const ACK: &[u8] = b"tested the exact inherited pipe pair";

#[test]
fn authenticates_two_independent_browser_pipes_in_the_child_and_refuses_bad_pairs() {
    for mode in [
        "valid",
        "wrong_pid",
        "wrong_opener",
        "file",
        "alias",
        "closed",
        "server_end",
    ] {
        let token = fixture_token();
        let (mut incoming, read) = chromium_pair(token, true);
        let (mut outgoing, write) = chromium_pair(token, false);
        let mut faux_client = None;
        let mut alternate_name = None;
        let sent = match mode {
            "file" => File::open(std::env::current_exe().unwrap()).unwrap(),
            "wrong_opener" => {
                let (name, server) = windows_fixture::named_server(true).unwrap();
                alternate_name = Some(name);
                incoming = server;
                read
            }
            "closed" => {
                drop(incoming);
                // Keep the original client handle open, but its server endpoint has closed.
                incoming = windows_fixture::named_pair(true).unwrap().0;
                read
            }
            "server_end" => {
                let (server, client) = windows_fixture::named_pair(false).unwrap();
                faux_client = Some(client);
                server
            }
            _ => read,
        };
        let mut command = Command::new(std::env::current_exe().unwrap());
        if let Some(name) = alternate_name {
            command.env(WRONG_OPENER_PIPE, name.to_os_string());
        }
        let mut child = command
            .args(["--exact", "stdio_fixture_child", "--ignored", "--nocapture"])
            .env(FIXTURE_MODE, mode)
            .stdin(Stdio::from(sent))
            .stdout(Stdio::from(write))
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        if mode == "valid" || mode == "wrong_opener" {
            let opener = if mode == "valid" {
                std::process::id()
            } else {
                child.id()
            };
            let verified = verify_server_ends(&incoming, &outgoing, opener);
            if let Err(error) = verified {
                let _ = child.kill();
                let _ = child.wait();
                panic!("{mode}: the fixture's server ends did not prove both PID roles: {error}");
            }
            framing::write(&mut incoming, COMMAND, FROM_CHROME).unwrap();
        }
        let deadline = Instant::now() + Duration::from_secs(6);
        let mut status = child.try_wait().unwrap();
        while status.is_none() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(15));
            status = child.try_wait().unwrap();
        }
        if status.is_none() {
            child.kill().unwrap();
            child.wait().unwrap();
            panic!("synthetic stdio child timed out in {mode}");
        }
        let mut output = Vec::new();
        outgoing.read_to_end(&mut output).unwrap();
        let mut stderr = String::new();
        child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut stderr)
            .unwrap();
        assert!(
            status.unwrap().success(),
            "{mode}: {} {stderr}",
            String::from_utf8_lossy(&output)
        );
        if mode == "valid" {
            assert!(output.windows(ACK.len()).any(|chunk| chunk == ACK));
            assert!(stderr.contains("inherited minimum-rights endpoints:"));
        }
        if mode == "wrong_opener" {
            assert!(stderr.contains("wrong opener rejected"));
        }
        if !stderr.is_empty() {
            eprint!("{mode}: {stderr}");
        }
        drop(faux_client);
    }
}

fn fixture_token() -> u64 {
    use windows::Win32::Security::Cryptography::{
        BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
    };
    let mut bytes = [0; 8];
    // SAFETY: The system generator fills all eight bytes without an algorithm handle.
    unsafe { BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG) }
        .ok()
        .unwrap();
    u64::from_le_bytes(bytes)
}

fn chromium_pair(token: u64, browser_writes: bool) -> (File, File) {
    let direction = if browser_writes { "in" } else { "out" };
    let name = windows::core::HSTRING::from(format!(
        r"\\.\pipe\chrome.nativeMessaging.{direction}.{token:x}"
    ));
    let server = windows_fixture::named_server_at(&name, browser_writes).unwrap();
    let client = windows_fixture::open_client(&name, browser_writes).unwrap();
    (server, client)
}

fn verify_server_ends(input: &File, output: &File, input_opener: u32) -> io::Result<()> {
    let deadline = Instant::now() + Duration::from_secs(2);
    while pipe::peer_pid(input, false).is_err() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    let browser = std::process::id();
    let observed = [
        pipe::peer_pid(input, true)?,
        pipe::peer_pid(input, false)?,
        pipe::peer_pid(output, true)?,
        pipe::peer_pid(output, false)?,
    ];
    if observed != [browser, input_opener, browser, browser] {
        return Err(io::Error::other(format!(
            "unexpected server-end PIDs: {observed:?}"
        )));
    }
    eprintln!("server-end input/output [server, opener]: {observed:?}");
    Ok(())
}

fn wrong_opener_child(browser: &HeldProcess) {
    let name = windows::core::HSTRING::from(std::env::var_os(WRONG_OPENER_PIPE).unwrap());
    let input = windows_fixture::open_client(&name, true).unwrap();
    let stdout = io::stdout();
    // SAFETY: The fixture owns no replacement stdout handle. Borrow this one only until
    // the same-access duplicate has been created.
    let borrowed = unsafe { BorrowedHandle::borrow_raw(stdout.as_raw_handle()) };
    let output = File::from(borrowed.try_clone_to_owned().unwrap());
    let mut pair = BrowserStdio { input, output };
    assert_eq!(pipe::peer_pid(&pair.input, true).unwrap(), browser.pid);
    match pipe::peer_pid(&pair.input, false) {
        Ok(opener) => assert_eq!(opener, std::process::id()),
        Err(error) => assert!(matches!(error.raw_os_error(), Some(1 | 50))),
    }
    assert_eq!(
        pair.verify(browser, FIXTURE_VENDOR).unwrap_err().kind(),
        io::ErrorKind::PermissionDenied
    );
    eprintln!("wrong opener rejected");
    // Keep both ends available until the test parent has checked the PID roles from its server.
    assert_eq!(
        framing::read(&mut pair.input, FROM_CHROME)
            .unwrap()
            .unwrap(),
        COMMAND
    );
}

#[test]
#[ignore = "launched with restricted inherited handles by its synthetic parent"]
fn stdio_fixture_child() {
    let mode = std::env::var(FIXTURE_MODE).unwrap();
    let sid = identity::current_sid().unwrap();
    let child = HeldProcess::open(std::process::id(), &sid).unwrap();
    let parent = child.parent(&sid).unwrap();
    match mode.as_str() {
        "valid" => {
            let mut pair = BrowserStdio::inherit(&parent, FIXTURE_VENDOR).unwrap();
            let evidence = pair.verify(&parent, FIXTURE_VENDOR).unwrap();
            for (direction, (reported, endpoint)) in ["in", "out"]
                .into_iter()
                .zip(evidence.into_iter().zip([&pair.input, &pair.output]))
            {
                let actual = pipe::peer_pid(endpoint, false).map_err(|e| e.raw_os_error());
                eprintln!(
                    "low-rights {direction} launch-parent={} child={} opener={actual:?}",
                    parent.pid, child.pid
                );
                match reported {
                    ClientOpener::Verified => {
                        assert_eq!(pipe::peer_pid(endpoint, false).unwrap(), parent.pid)
                    }
                    ClientOpener::ChromiumNamePair(code) => {
                        assert!(matches!(code, 1 | 50));
                        assert_eq!(actual, Err(Some(code)));
                    }
                }
            }
            eprintln!("inherited minimum-rights endpoints: {evidence:?}");
            assert_eq!(
                framing::read(&mut pair.input, FROM_CHROME)
                    .unwrap()
                    .unwrap(),
                COMMAND
            );
            pair.output.write_all(ACK).unwrap();
        }
        "wrong_pid" => assert!(BrowserStdio::inherit(&child, FIXTURE_VENDOR).is_err()),
        "wrong_opener" => wrong_opener_child(&parent),
        "file" | "closed" | "server_end" => {
            assert!(BrowserStdio::inherit(&parent, FIXTURE_VENDOR).is_err())
        }
        "alias" => {
            let pair = BrowserStdio::inherit(&parent, FIXTURE_VENDOR).unwrap();
            let alias = BrowserStdio {
                input: pair.output.try_clone().unwrap(),
                output: pair.output,
            };
            assert!(alias.verify(&parent, FIXTURE_VENDOR).is_err());
        }
        _ => panic!("unknown stdio fixture case"),
    }
}
