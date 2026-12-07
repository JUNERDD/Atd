use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read, Write},
    os::windows::io::{AsRawHandle, RawHandle},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{
            ERROR_BROKEN_PIPE, ERROR_NO_DATA, ERROR_PIPE_CONNECTED, ERROR_PIPE_LISTENING,
            ERROR_PIPE_NOT_CONNECTED, HANDLE, HLOCAL, LocalFree,
        },
        Security::{Authorization::*, *},
        Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX},
        System::Pipes::*,
    },
    core::HSTRING,
};

use super::{
    hello::FLAVOR,
    identity::{io_error, own},
};

pub const MAX_PIPE_INSTANCES: u32 = 9;
const POLL: Duration = Duration::from_millis(15);
const WRITE_SLICE: usize = 4096;

pub fn name(sid: &str) -> String {
    let hash = format!("{:x}", Sha256::digest(sid.as_bytes()));
    format!(r"\\.\pipe\atd-chrome-{FLAVOR}-{}", &hash[..24])
}

pub fn descriptor(sid: &str) -> String {
    format!("D:P(A;;GA;;;{sid})")
}

pub fn listen(name: &str, sid: &str, first: bool) -> io::Result<File> {
    // SAFETY: The explicit protected DACL is valid throughout CreateNamedPipeW. The
    // returned pipe is non-inheritable and its owner frees the LocalAlloc descriptor.
    unsafe {
        let mut descriptor_ptr = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            &HSTRING::from(descriptor(sid)),
            SDDL_REVISION_1,
            &mut descriptor_ptr,
            None,
        )
        .map_err(io_error)?;
        let attrs = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor_ptr.0,
            bInheritHandle: false.into(),
        };
        let options = if first {
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE
        } else {
            PIPE_ACCESS_DUPLEX
        };
        let raw = CreateNamedPipeW(
            &HSTRING::from(name),
            options,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
            MAX_PIPE_INSTANCES,
            65_536,
            65_536,
            100,
            Some(&attrs),
        );
        let owned = own(raw);
        LocalFree(Some(HLOCAL(descriptor_ptr.0)));
        Ok(File::from(owned?))
    }
}

pub fn accept(file: &File) -> io::Result<bool> {
    // SAFETY: This owner uses a nonblocking server handle and does not pass OVERLAPPED.
    unsafe {
        match ConnectNamedPipe(HANDLE(file.as_raw_handle()), None) {
            Ok(()) => Ok(false), // In NOWAIT mode the server has entered the listening state.
            Err(e) if e.code() == ERROR_PIPE_CONNECTED.to_hresult() => Ok(true),
            Err(e) if e.code() == ERROR_PIPE_LISTENING.to_hresult() => Ok(false),
            Err(e) if e.code() == ERROR_NO_DATA.to_hresult() => {
                DisconnectNamedPipe(HANDLE(file.as_raw_handle())).map_err(io_error)?;
                Ok(false)
            }
            Err(e) => Err(io_error(e)),
        }
    }
}

pub fn peer_pid(file: &File, server: bool) -> io::Result<u32> {
    let mut pid = 0;
    // SAFETY: The handle is a connected named pipe and the PID output is writable.
    unsafe {
        if server {
            GetNamedPipeServerProcessId(HANDLE(file.as_raw_handle()), &mut pid)
        } else {
            GetNamedPipeClientProcessId(HANDLE(file.as_raw_handle()), &mut pid)
        }
    }
    .map_err(io_error)?;
    Ok(pid)
}

#[derive(Debug)]
pub struct Pipe {
    file: File,
    stop: Arc<AtomicBool>,
    deadline: Option<(Duration, Instant)>,
}

impl Pipe {
    pub fn new(file: File, stop: Arc<AtomicBool>) -> Self {
        Self {
            file,
            stop,
            deadline: None,
        }
    }

    /// Set an inactivity timeout for an I/O phase. A nonzero read or write starts a new
    /// interval. Use None while waiting idly for the first byte of an interactive frame.
    pub fn set_deadline(&mut self, duration: Option<Duration>) {
        self.deadline = duration.map(|value| (value, Instant::now()));
    }

    fn progressed(&mut self, bytes: usize) {
        if bytes != 0
            && let Some((_, last)) = &mut self.deadline
        {
            *last = Instant::now();
        }
    }

    pub fn peer_pid(&self, server: bool) -> io::Result<u32> {
        peer_pid(&self.file, server)
    }

    fn check(&self) -> io::Result<()> {
        if self.stop.load(Ordering::Acquire) {
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        if self
            .deadline
            .is_some_and(|(budget, last)| last.elapsed() >= budget)
        {
            return Err(io::ErrorKind::TimedOut.into());
        }
        Ok(())
    }

    pub fn bytes_available(&self) -> io::Result<bool> {
        self.check()?;
        let mut available = 0;
        // SAFETY: The pipe is open and the optional size output is writable.
        unsafe {
            PeekNamedPipe(
                HANDLE(self.file.as_raw_handle()),
                None,
                0,
                None,
                Some(&mut available),
                None,
            )
        }
        .map_err(io_error)?;
        Ok(available != 0)
    }
}

impl AsRawHandle for Pipe {
    fn as_raw_handle(&self) -> RawHandle {
        self.file.as_raw_handle()
    }
}

fn code(error: &io::Error, value: u32) -> bool {
    error.raw_os_error() == Some(value as i32)
}

impl Read for Pipe {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if output.is_empty() {
            return Ok(0);
        }
        loop {
            self.check()?;
            match self.file.read(output) {
                Err(e) if code(&e, ERROR_NO_DATA.0) => std::thread::sleep(POLL),
                Err(e) if code(&e, ERROR_BROKEN_PIPE.0) || code(&e, ERROR_PIPE_NOT_CONNECTED.0) => {
                    return Ok(0);
                }
                Ok(bytes) => {
                    self.progressed(bytes);
                    return Ok(bytes);
                }
                Err(error) => return Err(error),
            }
        }
    }
}

impl Write for Pipe {
    fn write(&mut self, input: &[u8]) -> io::Result<usize> {
        if input.is_empty() {
            return Ok(0);
        }
        loop {
            self.check()?;
            match self.file.write(&input[..input.len().min(WRITE_SLICE)]) {
                Ok(0) => std::thread::sleep(POLL),
                Ok(bytes) => {
                    self.progressed(bytes);
                    return Ok(bytes);
                }
                Err(e) if code(&e, ERROR_NO_DATA.0) => std::thread::sleep(POLL),
                Err(error) => return Err(error),
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_user_only_and_distinct_sid_names() {
        assert_eq!(descriptor("S-1-5-21-42"), "D:P(A;;GA;;;S-1-5-21-42)");
        assert!(name("S-1-5-21-42").starts_with(r"\\.\pipe\atd-chrome-"));
        assert_ne!(name("S-1-5-21-42"), name("S-1-5-21-43"));
    }
}
