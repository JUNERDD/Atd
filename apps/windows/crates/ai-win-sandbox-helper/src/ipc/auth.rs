use std::{io, os::windows::io::OwnedHandle};

use windows_sys::Win32::{
    Foundation::HANDLE,
    Security::Cryptography::{BCRYPT_HMAC_SHA256_ALG_HANDLE, BCryptHash},
};

use crate::{
    appcontainer::random,
    pipe::{Direction, HANDSHAKE_MS, Transfer},
};

const NONCE: usize = 32;

fn proof(
    key: &[u8; 32],
    role: &[u8; 6],
    server: &[u8; NONCE],
    client: &[u8],
) -> io::Result<[u8; 32]> {
    let message = [role.as_slice(), server, client].concat();
    let mut result = [0u8; 32];
    // SAFETY: All pointers refer to live buffers and their lengths; the provider is a system
    // pseudo-handle for HMAC-SHA256, supported on the Windows baseline.
    let status = unsafe {
        BCryptHash(
            BCRYPT_HMAC_SHA256_ALG_HANDLE,
            key.as_ptr(),
            key.len() as u32,
            message.as_ptr(),
            message.len() as u32,
            result.as_mut_ptr(),
            result.len() as u32,
        )
    };
    if status < 0 {
        return Err(io::Error::other(format!(
            "sandbox IPC authentication failed: {status:#010x}"
        )));
    }
    Ok(result)
}

pub(crate) fn authenticate(
    pipe: &OwnedHandle,
    key: &[u8; 32],
    cancel: &[HANDLE],
) -> io::Result<()> {
    let nonce = random::<NONCE>()?;
    let transport = Transfer::new(pipe, cancel)?;
    let mut hello = [0u8; NONCE + 32];
    hello[..NONCE].copy_from_slice(&nonce);
    hello[NONCE..].copy_from_slice(&proof(key, b"hello1", &nonce, &[])?);
    transport.exact(&mut hello, Direction::Write, HANDSHAKE_MS)?;
    let mut reply = [0u8; NONCE + 32];
    transport.exact(&mut reply, Direction::Read, HANDSHAKE_MS)?;
    let (client, tag) = reply.split_at(NONCE);
    let expected = proof(key, b"client", &nonce, client)?;
    let difference = expected
        .iter()
        .zip(tag)
        .fold(0, |value, (left, right)| value | (left ^ right));
    if difference != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "sandbox IPC client proof did not match",
        ));
    }
    transport.exact(
        &mut proof(key, b"server", &nonce, client)?,
        Direction::Write,
        HANDSHAKE_MS,
    )
}
