use std::{io, os::windows::io::AsRawHandle};

use windows_sys::Win32::{
    Foundation::{ERROR_INVALID_PARAMETER, HANDLE},
    System::Threading::{GetProcessId, PROCESS_SYNCHRONIZE},
};

use crate::{
    job::parent_alive,
    native::{creation_time, open_process},
};

#[derive(Clone, Copy)]
pub(super) struct LaunchOwner {
    pub(super) pid: u32,
    pub(super) created: u64,
}

impl LaunchOwner {
    pub(super) fn read(handle: HANDLE) -> io::Result<Self> {
        // SAFETY: The process handle has query rights and stays open for the call.
        let pid = unsafe { GetProcessId(handle) };
        if pid == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            pid,
            created: creation_time(handle)?,
        })
    }

    pub(super) fn parse(stamp: &str, separator: char) -> Option<Self> {
        fn decimal<T: std::str::FromStr>(field: &str) -> Option<T> {
            if field.starts_with('0') || !field.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            field.parse().ok()
        }
        let (pid, created) = stamp.split_once(separator)?;
        Some(Self {
            pid: decimal(pid)?,
            created: decimal(created)?,
        })
    }

    pub(super) fn alive(self) -> io::Result<bool> {
        match open_process(self.pid, PROCESS_SYNCHRONIZE) {
            Ok(process) => {
                let handle = process.as_raw_handle();
                Ok(creation_time(handle)? == self.created && parent_alive(handle)?)
            }
            Err(error) if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) => Ok(false),
            Err(error) => Err(error),
        }
    }
}
