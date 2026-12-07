#![cfg(windows)]

mod windows_fixture;

use ai_win_chrome_host::{
    framing::{self, FROM_CHROME, TO_CHROME},
    identity::{self, HeldProcess},
    relay,
};
use std::{
    fs::File,
    io::{self, Cursor, Read, Write},
    process::{Child, Command, Stdio},
    sync::{Arc, atomic::AtomicBool, mpsc},
    thread,
    time::{Duration, Instant},
};

const PEER_FIXTURE: &str = "ATD_CHROME_RELAY_SYNTHETIC_PEER";

struct FixturePeer {
    child: Child,
    identity: Option<HeldProcess>,
}
impl FixturePeer {
    fn open() -> Self {
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "relay_fixture_peer", "--ignored"])
            .env(PEER_FIXTURE, "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut peer = Self {
            child,
            identity: None,
        };
        peer.identity =
            Some(HeldProcess::open(peer.child.id(), &identity::current_sid().unwrap()).unwrap());
        peer
    }

    fn close(&mut self) {
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(3);
        while self.child.try_wait().unwrap().is_none() {
            assert!(
                Instant::now() < deadline,
                "fixture peer did not observe its stdin EOF"
            );
            thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for FixturePeer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
#[ignore = "started and stopped by the synthetic relay fixture only"]
fn relay_fixture_peer() {
    assert_eq!(std::env::var(PEER_FIXTURE).unwrap(), "1");
    let _ = io::stdin().read(&mut [0u8; 1]).unwrap();
}

struct ObservedIo {
    file: File,
    entered: Option<mpsc::Sender<()>>,
    ended: mpsc::Sender<()>,
}

impl ObservedIo {
    fn mark_entered(&mut self) {
        if let Some(entered) = self.entered.take() {
            let _ = entered.send(());
        }
    }
}

impl Read for ObservedIo {
    fn read(&mut self, data: &mut [u8]) -> io::Result<usize> {
        self.mark_entered();
        self.file.read(data)
    }
}

impl Write for ObservedIo {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > 65536 {
            self.mark_entered();
        }
        self.file.write(data)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

impl Drop for ObservedIo {
    fn drop(&mut self) {
        let _ = self.ended.send(());
    }
}

struct RepeatFrame(Cursor<Vec<u8>>);
impl Read for RepeatFrame {
    fn read(&mut self, data: &mut [u8]) -> io::Result<usize> {
        let count = self.0.read(data)?;
        if count == 0 {
            self.0.set_position(0);
            self.0.read(data)
        } else {
            Ok(count)
        }
    }
}

#[test]
fn peer_exit_cancels_blocked_native_reads_and_backpressured_native_writes() {
    let mut peer = FixturePeer::open();
    let held = peer.identity.take().unwrap();
    let (browser_input, reader) = windows_fixture::named_pair(true).unwrap();
    let (browser_output, writer) = windows_fixture::named_pair(false).unwrap();
    let (entries, entered) = mpsc::channel();
    let (exits, dropped) = mpsc::channel();
    let reader = ObservedIo {
        file: reader,
        entered: Some(entries.clone()),
        ended: exits.clone(),
    };
    let writer = ObservedIo {
        file: writer,
        entered: Some(entries),
        ended: exits,
    };
    let payload = format!(
        r#"{{"v":1,"t":"fixture","data":"{}"}}"#,
        "a".repeat(512 * 1024)
    );
    let mut frame = Vec::new();
    framing::write(&mut frame, payload.as_bytes(), TO_CHROME).unwrap();
    let (result, finished) = mpsc::sync_channel(1);
    let owner = thread::spawn(move || {
        let _ = result.send(relay::run(
            (reader, io::sink(), FROM_CHROME),
            (RepeatFrame(Cursor::new(frame)), writer, TO_CHROME),
            Arc::new(AtomicBool::new(false)),
            || held.has_exited(),
        ));
    });
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    assert!(matches!(
        finished.recv_timeout(Duration::from_millis(130)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    let closing = Instant::now();
    peer.close();
    finished
        .recv_timeout(Duration::from_secs(2))
        .unwrap()
        .unwrap();
    assert!(closing.elapsed() < Duration::from_secs(2));
    for _ in 0..2 {
        dropped.recv_timeout(Duration::from_millis(200)).unwrap();
    }
    owner.join().unwrap();
    std::hint::black_box((browser_input, browser_output));
}

#[test]
fn idle_live_session_remains_open_and_relays_binary_frames_in_both_directions() {
    let mut peer = FixturePeer::open();
    let held = peer.identity.take().unwrap();
    let (mut browser_input, inbound) = windows_fixture::named_pair(true).unwrap();
    let (mut shell_input, bridge_in) = windows_fixture::named_pair(false).unwrap();
    let (mut shell_output, bridge_out) = windows_fixture::named_pair(true).unwrap();
    let (mut browser_output, outbound) = windows_fixture::named_pair(false).unwrap();
    let (result, finished) = mpsc::sync_channel(1);
    let owner = thread::spawn(move || {
        let _ = result.send(relay::run(
            (inbound, bridge_in, FROM_CHROME),
            (bridge_out, outbound, TO_CHROME),
            Arc::new(AtomicBool::new(false)),
            || held.has_exited(),
        ));
    });
    let (send, receives) = mpsc::sync_channel::<()>(2);
    let (ack, acknowledged) = mpsc::sync_channel(2);
    let traffic = thread::spawn(move || {
        for () in receives {
            let payload = "{\r\n\"v\":1,\"t\":\"门🦉\"\r\n}".as_bytes();
            framing::write(&mut browser_input, payload, FROM_CHROME).unwrap();
            assert_eq!(
                framing::read(&mut shell_input, FROM_CHROME)
                    .unwrap()
                    .unwrap(),
                payload
            );
            framing::write(&mut shell_output, payload, TO_CHROME).unwrap();
            assert_eq!(
                framing::read(&mut browser_output, TO_CHROME)
                    .unwrap()
                    .unwrap(),
                payload
            );
            ack.send(()).unwrap();
        }
        // Let the supervisor observe peer exit before closing these valid stdio endpoints.
        (browser_input, shell_input, shell_output, browser_output)
    });
    for _ in 0..2 {
        assert!(matches!(
            finished.recv_timeout(Duration::from_millis(300)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));
        send.send(()).unwrap();
        acknowledged.recv_timeout(Duration::from_secs(2)).unwrap();
    }
    peer.close();
    finished
        .recv_timeout(Duration::from_secs(2))
        .unwrap()
        .unwrap();
    owner.join().unwrap();
    drop(send);
    drop(traffic.join().unwrap());
}
