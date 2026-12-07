#![cfg(windows)]

mod windows_fixture;

use ai_win_chrome_host::{
    browser_stdio::BrowserStdio,
    framing::{self, FROM_CHROME},
    identity::{self, HeldProcess},
};
use std::{
    fs::File,
    io::Read,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const FIXTURE_MODE: &str = "ATD_CHROME_STDIO_FIXTURE_CASE";
const COMMAND: &[u8] = br#"{"v":1,"t":"stdio.fixture"}"#;
const ACK: &[u8] = b"tested the exact inherited pipe pair";

#[test]
fn authenticates_two_independent_browser_pipes_in_the_child_and_refuses_bad_pairs() {
    for mode in [
        "valid",
        "wrong_pid",
        "file",
        "alias",
        "closed",
        "server_end",
    ] {
        let (mut incoming, read) = windows_fixture::named_pair(true).unwrap();
        let (mut outgoing, write) = windows_fixture::named_pair(false).unwrap();
        let mut faux_client = None;
        let sent = match mode {
            "file" => File::open(std::env::current_exe().unwrap()).unwrap(),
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
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "stdio_fixture_child", "--ignored", "--nocapture"])
            .env(FIXTURE_MODE, mode)
            .stdin(Stdio::from(sent))
            .stdout(Stdio::from(write))
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        if mode == "valid" {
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
        }
        drop(faux_client);
    }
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
            let mut pair = BrowserStdio::inherit(&parent).unwrap();
            assert_eq!(
                framing::read(&mut pair.input, FROM_CHROME)
                    .unwrap()
                    .unwrap(),
                COMMAND
            );
            use std::io::Write;
            pair.output.write_all(ACK).unwrap();
        }
        "wrong_pid" => assert!(BrowserStdio::inherit(&child).is_err()),
        "file" | "closed" | "server_end" => assert!(BrowserStdio::inherit(&parent).is_err()),
        "alias" => {
            let pair = BrowserStdio::inherit(&parent).unwrap();
            let alias = BrowserStdio {
                input: pair.output.try_clone().unwrap(),
                output: pair.output,
            };
            assert!(alias.verify(&parent).is_err());
        }
        _ => panic!("unknown stdio fixture case"),
    }
}
