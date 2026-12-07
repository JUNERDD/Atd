#![cfg(windows)]

use ai_win_chrome_host::{framing, identity, pipe, pipe_connect};
use std::{
    io::{self, Write},
    sync::{Arc, atomic::AtomicBool},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

fn fixture() -> (pipe::Pipe, pipe::Pipe) {
    let sid = identity::current_sid().unwrap();
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let name = format!("{}-test-{}-{nonce}", pipe::name(&sid), std::process::id());
    let listener = pipe::listen(&name, &sid, true).unwrap();
    assert!(pipe::listen(&name, &sid, true).is_err());
    let client = pipe_connect::connect(&name).unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    while !pipe::accept(&listener).unwrap() {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        pipe::peer_pid(&listener, false).unwrap(),
        std::process::id()
    );
    assert_eq!(pipe::peer_pid(&client, true).unwrap(), std::process::id());
    let stop = Arc::new(AtomicBool::new(false));
    (
        pipe::Pipe::new(client, stop.clone()),
        pipe::Pipe::new(listener, stop),
    )
}

#[test]
fn first_instance_and_binary_frames_use_a_synthetic_current_user_pipe() {
    let (mut left, mut right) = fixture();
    left.set_deadline(Some(Duration::from_secs(2)));
    right.set_deadline(Some(Duration::from_secs(2)));
    let body = b"{\r\n\"t\":\"hello\",\"v\":1\r\n}";
    framing::write(&mut left, body, framing::FROM_CHROME).unwrap();
    assert_eq!(
        framing::read(&mut right, framing::FROM_CHROME)
            .unwrap()
            .unwrap(),
        body
    );
    framing::write(&mut right, body, framing::TO_CHROME).unwrap();
    assert_eq!(
        framing::read(&mut left, framing::TO_CHROME)
            .unwrap()
            .unwrap(),
        body
    );
}

#[test]
fn slow_nonzero_frame_progress_extends_the_deadline() {
    let (mut left, mut right) = fixture();
    right.set_deadline(Some(Duration::from_millis(450)));
    let body = b"{}";
    let mut wire = Vec::new();
    framing::write(&mut wire, body, framing::TO_CHROME).unwrap();
    thread::scope(|scope| {
        scope.spawn(move || {
            for byte in wire {
                left.write_all(&[byte]).unwrap();
                thread::sleep(Duration::from_millis(115));
            }
        });
        assert_eq!(
            framing::read(&mut right, framing::TO_CHROME)
                .unwrap()
                .unwrap(),
            body
        );
    });
}

#[test]
fn partial_frame_times_out_but_an_idle_pipe_can_wait_and_close_normally() {
    let (mut left, mut right) = fixture();
    let budget = Duration::from_millis(110);
    right.set_deadline(None);
    thread::sleep(budget * 2);
    assert!(!right.bytes_available().unwrap());
    left.write_all(&[2, 0]).unwrap();
    assert!(right.bytes_available().unwrap());
    right.set_deadline(Some(budget));
    let since = Instant::now();
    assert_eq!(
        framing::read(&mut right, framing::TO_CHROME)
            .unwrap_err()
            .kind(),
        io::ErrorKind::TimedOut
    );
    assert!(since.elapsed() >= budget);
    let (left, mut right) = fixture();
    drop(left);
    assert_eq!(framing::read(&mut right, framing::TO_CHROME).unwrap(), None);
}
