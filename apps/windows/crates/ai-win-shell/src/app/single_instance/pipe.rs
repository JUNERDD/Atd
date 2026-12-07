use ai_win_core::explorer_protocol::{Command, encode};
use ai_win_platform::{
    authenticode::{decode_sha256_pin, verify_file_leaf_pin},
    identity::{HeldProcess, hold_image},
    pipe::verify_same_user_peer,
};
use atd_install::transition::InstanceIdentity;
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

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Transport {
    Received,
    Absent,
}

#[derive(Debug)]
pub(super) struct Peer(HeldProcess);

impl Peer {
    pub(super) fn is_alive(&self) -> bool {
        self.0.is_alive()
    }
}

pub(super) fn client_peer(pipe: HANDLE, expected: &Path, signed: bool) -> Option<Peer> {
    verify_peer(pipe, false, expected, signed).ok()
}

pub(super) fn send(
    identity: &InstanceIdentity,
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

fn verify_peer(pipe: HANDLE, server: bool, expected: &Path, signed: bool) -> Result<Peer, String> {
    let peer = verify_same_user_peer(pipe, server, expected).map_err(|e| e.to_string())?;
    if signed {
        verify_image(expected)?;
        peer.ensure_live().map_err(|e| e.to_string())?;
    }
    Ok(Peer(peer))
}

fn verify_image(path: &Path) -> Result<File, String> {
    let image = hold_image(path).map_err(|e| e.to_string())?;
    let pin = if cfg!(debug_assertions) {
        option_env!("ATD_WINDOWS_DEV_SIGNER_SHA256")
    } else {
        Some(
            option_env!("ATD_WINDOWS_TOAST_SIGNER_SHA256")
                .ok_or("The installed Atd has no publisher certificate pin.")?,
        )
    };
    if let Some(pin) = pin
        && !decode_sha256_pin(pin).is_some_and(|digest| verify_file_leaf_pin(&image, path, &digest))
    {
        return Err("Atd's activation executable has an unexpected signature.".into());
    }
    Ok(image)
}
