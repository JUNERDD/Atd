use std::{
    io,
    mem::size_of,
    os::windows::io::{AsRawHandle, OwnedHandle},
    ptr,
};

use windows_sys::Win32::{
    Foundation::{
        ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, GENERIC_READ, GENERIC_WRITE, HANDLE, WAIT_OBJECT_0,
    },
    Security::{
        Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1},
        SECURITY_ATTRIBUTES,
    },
    Storage::FileSystem::{
        CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, OPEN_EXISTING,
        PIPE_ACCESS_DUPLEX, ReadFile, SECURITY_ANONYMOUS, SECURITY_SQOS_PRESENT, WriteFile,
    },
    System::{
        IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED},
        Pipes::{
            ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeClientProcessId,
            GetNamedPipeServerProcessId, PIPE_REJECT_REMOTE_CLIENTS,
        },
        Threading::{CreateEventW, WaitForMultipleObjects},
    },
};

use crate::{
    native::{Local, check, owned, wide},
    storage::current_user_sid,
};

pub(crate) const BUFFER_BYTES: usize = 64 * 1024;
pub(crate) const HANDSHAKE_MS: u32 = 5_000;

pub(crate) fn server(name: &str) -> io::Result<OwnedHandle> {
    let path = wide(name);
    let sddl = wide(format!("D:P(A;;GA;;;{})", current_user_sid()?));
    let mut sd = Local(ptr::null_mut());
    // SAFETY: The string is NUL-terminated and sd is a valid LocalFree slot for the output.
    check(unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut sd.0,
            ptr::null_mut(),
        )
    })?;
    let security = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd.0,
        bInheritHandle: 0,
    };
    // SAFETY: The path and descriptor remain valid throughout the call.
    owned(unsafe {
        CreateNamedPipeW(
            path.as_ptr(),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_REJECT_REMOTE_CLIENTS,
            1,
            BUFFER_BYTES as u32,
            BUFFER_BYTES as u32,
            0,
            &security,
        )
    })
}

pub(crate) fn client(name: &str) -> io::Result<OwnedHandle> {
    let path = wide(name);
    // SAFETY: The path is NUL-terminated. Anonymous SQOS prevents the peer from impersonating us.
    owned(unsafe {
        CreateFileW(
            path.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            0,
            ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS,
            ptr::null_mut(),
        )
    })
}

pub(crate) fn client_pid(pipe: &OwnedHandle) -> io::Result<u32> {
    let mut pid = 0;
    // SAFETY: pipe is the connected server end; pid points to a writable slot.
    check(unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) })?;
    Ok(pid)
}

pub(crate) fn server_pid(pipe: &OwnedHandle) -> io::Result<u32> {
    let mut pid = 0;
    // SAFETY: pipe is the connected client end; pid points to a writable slot.
    check(unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid) })?;
    Ok(pid)
}

pub(crate) fn connect(pipe: &OwnedHandle, cancel: &[HANDLE], timeout: u32) -> io::Result<()> {
    let event = event()?;
    let mut operation = overlapped(&event);
    // SAFETY: pipe, event and operation live until any pending I/O is drained.
    if unsafe { ConnectNamedPipe(pipe.as_raw_handle(), &mut operation) } != 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32) {
        return Ok(());
    }
    if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
        return Err(error);
    }
    wait_io(pipe, &operation, cancel, timeout).map(|_| ())
}

pub(crate) fn disconnect(pipe: &OwnedHandle) {
    // SAFETY: The retained server end is no longer in use by a pending operation.
    unsafe { DisconnectNamedPipe(pipe.as_raw_handle()) };
}

pub(crate) fn event() -> io::Result<OwnedHandle> {
    // SAFETY: NULL security and name create a private manual-reset event.
    owned(unsafe { CreateEventW(ptr::null(), 1, 0, ptr::null()) })
}

fn overlapped(event: &OwnedHandle) -> OVERLAPPED {
    OVERLAPPED {
        hEvent: event.as_raw_handle(),
        ..Default::default()
    }
}

fn wait_io(
    pipe: &OwnedHandle,
    operation: &OVERLAPPED,
    cancel: &[HANDLE],
    timeout: u32,
) -> io::Result<usize> {
    let mut wait = vec![operation.hEvent];
    wait.extend_from_slice(cancel);
    let mut bytes = 0;
    // SAFETY: All handles remain open. Operation and its buffers remain live until I/O finishes.
    if unsafe { WaitForMultipleObjects(wait.len() as u32, wait.as_ptr(), 0, timeout) }
        != WAIT_OBJECT_0
    {
        // SAFETY: Cancel and drain before allowing the caller's buffers to be dropped.
        unsafe {
            CancelIoEx(pipe.as_raw_handle(), operation);
            GetOverlappedResult(pipe.as_raw_handle(), operation, &mut bytes, 1);
        }
        return Err(io::Error::new(
            io::ErrorKind::Interrupted,
            "Windows sandbox pipe operation stopped or timed out",
        ));
    }
    // SAFETY: The event signalled and the overlapped operation is still live.
    check(unsafe { GetOverlappedResult(pipe.as_raw_handle(), operation, &mut bytes, 0) })?;
    Ok(bytes as usize)
}

#[derive(Clone, Copy)]
pub(crate) enum Direction {
    Read,
    Write,
}

pub(crate) struct Transfer<'a> {
    pipe: &'a OwnedHandle,
    event: OwnedHandle,
    cancel: &'a [HANDLE],
}

impl<'a> Transfer<'a> {
    pub(crate) fn new(pipe: &'a OwnedHandle, cancel: &'a [HANDLE]) -> io::Result<Self> {
        Ok(Self {
            pipe,
            event: event()?,
            cancel,
        })
    }

    pub(crate) fn once(
        &self,
        data: &mut [u8],
        direction: Direction,
        timeout: u32,
    ) -> io::Result<usize> {
        let mut operation = overlapped(&self.event);
        let handle = self.pipe.as_raw_handle();
        // SAFETY: data and operation are retained until I/O finishes or cancellation is drained.
        let ready = unsafe {
            match direction {
                Direction::Read => ReadFile(
                    handle,
                    data.as_mut_ptr(),
                    data.len() as u32,
                    ptr::null_mut(),
                    &mut operation,
                ),
                Direction::Write => WriteFile(
                    handle,
                    data.as_ptr(),
                    data.len() as u32,
                    ptr::null_mut(),
                    &mut operation,
                ),
            }
        };
        if ready == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                return Err(error);
            }
            return wait_io(self.pipe, &operation, self.cancel, timeout);
        }
        let mut length = 0;
        // SAFETY: ReadFile or WriteFile completed synchronously; operation remains valid.
        check(unsafe { GetOverlappedResult(handle, &operation, &mut length, 0) })?;
        Ok(length as usize)
    }

    pub(crate) fn exact(
        &self,
        mut data: &mut [u8],
        direction: Direction,
        timeout: u32,
    ) -> io::Result<()> {
        while !data.is_empty() {
            let size = self.once(data, direction, timeout)?;
            if size == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "sandbox pipe closed",
                ));
            }
            data = &mut data[size..];
        }
        Ok(())
    }
}
