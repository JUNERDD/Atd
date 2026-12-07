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
        if data.len() > 4 {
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
fn either_peer_exit_cancels_native_read_and_backpressured_write() {
    for closing in [Some(0), Some(1)] {
        blocked_session(closing);
    }
}

#[test]
fn live_peers_with_a_stalled_in_flight_frame_time_out() {
    blocked_session(None);
}

fn blocked_session(closing: Option<usize>) {
    let mut peers = [FixturePeer::open(), FixturePeer::open()];
    let [browser, shell] = peers.each_mut().map(|peer| peer.identity.take().unwrap());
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
    let frame = encode(&payload(512 * 1024));
    let (result, finished) = mpsc::sync_channel(1);
    let owner = thread::spawn(move || {
        let _ = result.send(relay::run(
            (reader, io::sink(), FROM_CHROME),
            (RepeatFrame(Cursor::new(frame)), writer, TO_CHROME),
            Arc::new(AtomicBool::new(false)),
            || browser.has_exited() || shell.has_exited(),
        ));
    });
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    let started = Instant::now();
    assert!(matches!(
        finished.recv_timeout(Duration::from_millis(130)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    if let Some(index) = closing {
        let closing = Instant::now();
        peers[index].close();
        finished
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .unwrap();
        assert!(closing.elapsed() < Duration::from_secs(2));
    } else {
        let result = finished.recv_timeout(Duration::from_secs(7)).unwrap();
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
        assert!(started.elapsed() > Duration::from_secs(4));
        assert!(
            peers
                .iter_mut()
                .all(|peer| peer.child.try_wait().unwrap().is_none())
        );
    }
    for _ in 0..2 {
        dropped.recv_timeout(Duration::from_millis(200)).unwrap();
    }
    owner.join().unwrap();
    std::hint::black_box((browser_input, browser_output));
}

struct SlowReader(File);

impl Read for SlowReader {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        thread::sleep(Duration::from_millis(220));
        let size = bytes.len().min(1024);
        self.0.read(&mut bytes[..size])
    }
}

#[test]
fn slow_native_writes_with_real_progress_relay_a_complete_frame() {
    let (browser_input, inbound) = windows_fixture::named_pair(true).unwrap();
    let (browser_output, outbound) = windows_fixture::named_pair(false).unwrap();
    let contents = payload(32 * 1024);
    let frame = encode(&contents);
    let (result, finished) = mpsc::sync_channel(1);
    let (received, body) = mpsc::sync_channel(1);
    let started = Instant::now();
    let owner = thread::spawn(move || {
        let _ = result.send(relay::run(
            (inbound, io::sink(), FROM_CHROME),
            (Cursor::new(frame), outbound, TO_CHROME),
            Arc::new(AtomicBool::new(false)),
            || false,
        ));
    });
    let receiver = thread::spawn(move || {
        let mut reader = SlowReader(browser_output);
        let _ = received.send(framing::read(&mut reader, TO_CHROME));
    });
    assert!(matches!(
        finished.recv_timeout(Duration::from_millis(5300)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    assert_eq!(
        body.recv_timeout(Duration::from_secs(12))
            .unwrap()
            .unwrap()
            .unwrap(),
        contents
    );
    assert!(started.elapsed() > Duration::from_secs(5));
    finished
        .recv_timeout(Duration::from_secs(2))
        .unwrap()
        .unwrap();
    owner.join().unwrap();
    receiver.join().unwrap();
    drop(browser_input);
}

fn payload(size: usize) -> Vec<u8> {
    format!(r#"{{"v":1,"t":"fixture","data":"{}"}}"#, "a".repeat(size)).into_bytes()
}

fn encode(payload: &[u8]) -> Vec<u8> {
    let mut frame = Vec::new();
    framing::write(&mut frame, payload, TO_CHROME).unwrap();
    frame
}

#[test]
fn idle_session_relays_fragmented_frames_and_closes_on_clean_eof() {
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
            || false,
        ));
    });
    let (send, receives) = mpsc::sync_channel::<()>(2);
    let (ack, acknowledged) = mpsc::sync_channel(2);
    let traffic = thread::spawn(move || {
        for () in receives {
            let payload = "{\r\n\"v\":1,\"t\":\"门🦉\"\r\n}".as_bytes();
            let wire = encode(payload);
            for piece in wire.chunks(2) {
                browser_input.write_all(piece).unwrap();
                thread::sleep(Duration::from_millis(15));
            }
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
        (browser_input, shell_input, shell_output, browser_output)
    });
    for idle in [Duration::from_millis(5300), Duration::from_millis(300)] {
        assert!(matches!(
            finished.recv_timeout(idle),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));
        send.send(()).unwrap();
        acknowledged.recv_timeout(Duration::from_secs(2)).unwrap();
    }
    drop(send);
    let (browser_input, shell_input, shell_output, browser_output) = traffic.join().unwrap();
    drop(browser_input);
    finished
        .recv_timeout(Duration::from_secs(2))
        .unwrap()
        .unwrap();
    owner.join().unwrap();
    drop((shell_input, shell_output, browser_output));
}
