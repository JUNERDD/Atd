use crate::protocol::{Command, encode};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{
            CloseHandle, ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, HANDLE, HLOCAL, LocalFree,
            WAIT_TIMEOUT,
        },
        Security::{Authorization::ConvertSidToStringSidW, *},
        Storage::FileSystem::{SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT},
        System::{
            Pipes::{
                GetNamedPipeClientProcessId, GetNamedPipeServerProcessId, PIPE_NOWAIT,
                SetNamedPipeHandleState,
            },
            Threading::*,
        },
    },
    core::PWSTR,
};

struct Owned(HANDLE);
impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: Only owned kernel handles are wrapped.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

#[derive(Debug)]
pub struct Identity {
    pub sid: String,
    pub pipe: String,
    pub mutex: &'static str,
}

impl Identity {
    pub fn current() -> Result<Self, String> {
        let sid = own_sid().map_err(|e| e.to_string())?;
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

fn own_sid() -> windows::core::Result<String> {
    // SAFETY: This pseudo-handle refers to the current process and requires no closure.
    sid(unsafe { GetCurrentProcess() })
}

fn sid(process: HANDLE) -> windows::core::Result<String> {
    // SAFETY: Token information is queried into aligned storage sized by the first call.
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut token)?;
        let token = Owned(token);
        let mut bytes = 0;
        let _ = GetTokenInformation(token.0, TokenUser, None, 0, &mut bytes);
        if bytes == 0 {
            return Err(windows::core::Error::from_thread());
        }
        let mut buffer = vec![0usize; (bytes as usize).div_ceil(size_of::<usize>())];
        GetTokenInformation(
            token.0,
            TokenUser,
            Some(buffer.as_mut_ptr().cast()),
            bytes,
            &mut bytes,
        )?;
        let user = &*(buffer.as_ptr().cast::<TOKEN_USER>());
        let mut output = PWSTR::null();
        ConvertSidToStringSidW(user.User.Sid, &mut output)?;
        let result = output.to_string().map_err(|_| {
            windows::core::Error::from_hresult(windows::Win32::Foundation::E_INVALIDARG)
        });
        LocalFree(Some(HLOCAL(output.as_ptr().cast())));
        result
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
    let mut pid = 0;
    // SAFETY: The client owns the live connected pipe.
    unsafe { GetNamedPipeServerProcessId(pipe, &mut pid) }.map_err(|e| e.to_string())?;
    let peer = verified_process(pid, &expected, !matches!(command, Command::ShowPanel))?;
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
pub struct Peer(HANDLE);

impl Peer {
    pub fn is_alive(&self) -> bool {
        // SAFETY: The retained process handle has SYNCHRONIZE access.
        unsafe { WaitForSingleObject(self.0, 0) == WAIT_TIMEOUT }
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        // SAFETY: A peer owns its OpenProcess handle.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

pub fn client_peer(pipe: HANDLE, expected: &Path, signed: bool) -> Option<Peer> {
    let mut pid = 0;
    // SAFETY: The caller owns a connected server pipe and provides writable PID storage.
    unsafe { GetNamedPipeClientProcessId(pipe, &mut pid) }.ok()?;
    let peer = verified_process(pid, expected, signed).ok()?;
    let mut confirmed = 0;
    // SAFETY: Verify that the same connected endpoint still identifies the held process.
    unsafe { GetNamedPipeClientProcessId(pipe, &mut confirmed) }.ok()?;
    (confirmed == pid && peer.is_alive()).then_some(peer)
}

fn verified_process(pid: u32, expected: &Path, signed: bool) -> Result<Peer, String> {
    // SAFETY: The process handle remains owned while querying its image and creation identity.
    let process = Peer(
        unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                pid,
            )
        }
        .map_err(|e| e.to_string())?,
    );
    let mut path = vec![0u16; 32768];
    let mut length = path.len() as u32;
    // SAFETY: The writable buffer is exactly the size supplied to the API.
    unsafe {
        QueryFullProcessImageNameW(
            process.0,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut length,
        )
    }
    .map_err(|e| e.to_string())?;
    let image = PathBuf::from(std::ffi::OsString::from_wide(&path[..length as usize]));
    if image.canonicalize().ok().as_deref() != Some(expected) {
        return Err("Atd's activation pipe belongs to a different executable.".into());
    }
    if sid(process.0)
        .ok()
        .zip(own_sid().ok())
        .is_none_or(|(peer, us)| peer != us)
    {
        return Err("Atd's activation pipe belongs to a different Windows account.".into());
    }
    if signed {
        super::verify_image(expected)?;
    }
    Ok(process)
}
