use std::{io, os::windows::io::OwnedHandle};

use windows_sys::Win32::Foundation::HANDLE;

use super::protocol::{REQUEST_LEN, Request};
use crate::{
    pipe::{Direction, HANDSHAKE_MS, Transfer},
    policy::invalid,
};

pub(crate) fn read_request(pipe: &OwnedHandle, cancel: &[HANDLE]) -> io::Result<[u8; REQUEST_LEN]> {
    let mut bytes = [0; REQUEST_LEN];
    Transfer::new(pipe, cancel)?.exact(&mut bytes, Direction::Read, HANDSHAKE_MS)?;
    Ok(bytes)
}

pub(crate) fn reply(
    pipe: &OwnedHandle,
    cancel: &[HANDLE],
    guardian: Option<HANDLE>,
) -> io::Result<()> {
    let transport = Transfer::new(pipe, cancel)?;
    let value = guardian.unwrap_or_default() as usize as u64;
    transport.exact(&mut value.to_le_bytes(), Direction::Write, HANDSHAKE_MS)?;
    // DisconnectNamedPipe discards unread writes; keep the first instance connected until acked.
    let mut ack = [0];
    transport.exact(&mut ack, Direction::Read, HANDSHAKE_MS)?;
    if ack != [1] {
        return Err(invalid("invalid sandbox broker receipt"));
    }
    Ok(())
}

pub(crate) fn call(
    pipe: &OwnedHandle,
    cancel: &[HANDLE],
    request: &Request<'_>,
) -> io::Result<HANDLE> {
    let transport = Transfer::new(pipe, cancel)?;
    transport.exact(&mut request.encode(), Direction::Write, HANDSHAKE_MS)?;
    let mut response = [0; 8];
    transport.exact(&mut response, Direction::Read, HANDSHAKE_MS)?;
    transport.exact(&mut [1], Direction::Write, HANDSHAKE_MS)?;
    let handle = u64::from_le_bytes(response);
    if handle == 0 || handle >= isize::MAX as u64 {
        return Err(io::Error::other(
            "the Windows sandbox broker rejected the launch",
        ));
    }
    Ok(handle as usize as HANDLE)
}
