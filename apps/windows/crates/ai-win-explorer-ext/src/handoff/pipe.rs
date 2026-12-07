use crate::protocol::{Command, encode};
use ai_win_platform::{
    identity::{HeldProcess, current_sid},
    pipe::verify_same_user_peer,
};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    thread,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, HANDLE},
    Storage::FileSystem::{SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT},
    System::Pipes::{PIPE_NOWAIT, SetNamedPipeHandleState},
};

#[derive(Debug)]
pub struct Identity {
    pub sid: String,
    pub pipe: String,
    pub mutex: &'static str,
}

impl Identity {
    pub fn current() -> Result<Self, String> {
        let sid = current_sid().map_err(|e| e.to_string())?;
        let hash = format!("{:x}", Sha256::digest(sid.as_bytes()));
        let (flavor, mutex) = if cfg!(debug_assertions) {
            ("dev", r"Local\com.junerdd.ai.dev.instance")
        } else {
            ("release", r"Local\com.junerdd.ai.instance")
        };
        let pipe = format!(r"\\.\pipe\atd-shell-{flavor}-{}", &hash[..24]);
        Ok(Self { sid, pipe, mutex })
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Transport {
    Received,
    Absent,
}

pub fn send(
    identity: &Identity,
    expected: &Path,
    command: &Command,
    timeout: Duration,
) -> Result<Transport, String> {
    let until = Instant::now() + timeout;
    let mut stream = loop {
        match OpenOptions::new()
            .read(true)
            .write(true)
            .security_qos_flags((SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION).0)
            .open(&identity.pipe)
        {
            Ok(stream) => break stream,
            Err(error) if error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND.0 as i32) => {
                if Instant::now() >= until {
                    return Ok(Transport::Absent);
                }
            }
            Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY.0 as i32) => {
                if Instant::now() >= until {
                    return Err("Atd's activation pipe is busy.".into());
                }
            }
            Err(error) => return Err(error.to_string()),
        }
        thread::sleep(Duration::from_millis(15));
    };
    let pipe = HANDLE(stream.as_raw_handle());
    let expected = expected.canonicalize().map_err(|e| e.to_string())?;
    let peer = verify_peer(
        pipe,
        true,
        &expected,
        !matches!(command, Command::ShowPanel),
    )?;
    if !peer.is_alive() {
        return Err("The first Atd instance exited before activation.".into());
    }
    // SAFETY: The pipe is uniquely owned and the mode applies only to this client endpoint.
    unsafe { SetNamedPipeHandleState(pipe, Some(&PIPE_NOWAIT), None, None) }
        .map_err(|e| e.to_string())?;
    stream
        .write_all(&encode(command.clone()))
        .map_err(|e| e.to_string())?;
    let result = receive_ack(
        &mut stream,
        until.max(Instant::now() + Duration::from_secs(3)),
    )?;
    if !peer.is_alive() {
        return Err("The first Atd instance exited during activation.".into());
    }
    Ok(result)
}

fn receive_ack(stream: &mut File, until: Instant) -> Result<Transport, String> {
    let mut ack = [0];
    loop {
        match stream.read(&mut ack) {
            Ok(1) if ack == [1] => return Ok(Transport::Received),
            Ok(1) => return Err("Atd rejected the Explorer activation.".into()),
            _ if Instant::now() >= until => {
                return Err("Atd did not acknowledge the Explorer activation.".into());
            }
            _ => thread::sleep(Duration::from_millis(15)),
        }
    }
}

#[derive(Debug)]
pub struct Peer(HeldProcess);

impl Peer {
    pub fn is_alive(&self) -> bool {
        self.0.is_alive()
    }
}

pub fn client_peer(pipe: HANDLE, expected: &Path, signed: bool) -> Option<Peer> {
    verify_peer(pipe, false, expected, signed).ok()
}

fn verify_peer(pipe: HANDLE, server: bool, expected: &Path, signed: bool) -> Result<Peer, String> {
    let peer = verify_same_user_peer(pipe, server, expected).map_err(|e| e.to_string())?;
    if signed {
        super::verify_image(expected)?;
        peer.ensure_live().map_err(|e| e.to_string())?;
    }
    Ok(Peer(peer))
}
