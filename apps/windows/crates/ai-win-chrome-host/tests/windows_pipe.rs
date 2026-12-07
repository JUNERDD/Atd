#![cfg(windows)]

use ai_win_chrome_host::{framing, identity, pipe, pipe_connect};
use std::{
    sync::{Arc, atomic::AtomicBool},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[test]
fn first_instance_and_binary_frames_use_a_synthetic_current_user_pipe() {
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
    let mut left = pipe::Pipe::new(client, stop.clone());
    let mut right = pipe::Pipe::new(listener, stop);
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
