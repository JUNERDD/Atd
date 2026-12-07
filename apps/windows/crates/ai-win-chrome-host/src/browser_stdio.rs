use std::{fs::File, io, os::windows::io::AsRawHandle};

use windows::{
    Wdk::Storage::FileSystem::{
        FILE_PIPE_BYTE_STREAM_TYPE, FILE_PIPE_CLIENT_END, FILE_PIPE_CONNECTED_STATE,
        FILE_PIPE_INBOUND, FILE_PIPE_LOCAL_INFORMATION, FILE_PIPE_OUTBOUND,
        FilePipeLocalInformation, NtQueryInformationFile,
    },
    Win32::{
        Foundation::{CompareObjectHandles, DUPLICATE_SAME_ACCESS, DuplicateHandle, HANDLE},
        System::{
            Console::{GetStdHandle, STD_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
            IO::IO_STATUS_BLOCK,
            Threading::GetCurrentProcess,
        },
    },
};

use super::{
    identity::{HeldProcess, denied, io_error, own},
    pipe,
};

#[derive(Debug)]
pub struct BrowserStdio {
    pub input: File,
    pub output: File,
}

impl BrowserStdio {
    pub fn inherit(browser: &HeldProcess) -> io::Result<Self> {
        browser.ensure_live()?;
        let result = Self {
            input: duplicate(STD_INPUT_HANDLE)?,
            output: duplicate(STD_OUTPUT_HANDLE)?,
        };
        result.verify(browser)?;
        Ok(result)
    }

    pub fn verify(&self, browser: &HeldProcess) -> io::Result<()> {
        browser.ensure_live()?;
        let read = HANDLE(self.input.as_raw_handle());
        let write = HANDLE(self.output.as_raw_handle());
        // SAFETY: Both retained handles remain open while their underlying objects are compared.
        if unsafe { CompareObjectHandles(read, write) }.as_bool() {
            return Err(denied());
        }
        // The Chromium server writes stdin (outbound) and reads stdout (inbound). Chromium
        // opens both client handles with data-only rights, so query the pipe's local state
        // instead of GetNamedPipeInfo, which requires FILE_READ_ATTRIBUTES on a writer.
        for (file, direction) in [
            (&self.input, FILE_PIPE_OUTBOUND),
            (&self.output, FILE_PIPE_INBOUND),
        ] {
            if !connected_client(file, direction) || pipe::peer_pid(file, true)? != browser.pid {
                return Err(denied());
            }
        }
        browser.ensure_live()
    }
}

fn duplicate(which: STD_HANDLE) -> io::Result<File> {
    // SAFETY: GetStdHandle borrows the inherited handle. Only the new noninheritable duplicate
    // becomes a File, and File performs native I/O without CRT translation.
    unsafe {
        let process = GetCurrentProcess();
        let mut copy = HANDLE::default();
        DuplicateHandle(
            process,
            GetStdHandle(which).map_err(io_error)?,
            process,
            &mut copy,
            0,
            false,
            DUPLICATE_SAME_ACCESS,
        )
        .map_err(io_error)?;
        Ok(File::from(own(copy)?))
    }
}

fn connected_client(file: &File, direction: u32) -> bool {
    let mut info = FILE_PIPE_LOCAL_INFORMATION::default();
    let mut status = IO_STATUS_BLOCK::default();
    // SAFETY: The two outputs are distinct and sized for this query. Chromium's client
    // stdio handles are synchronous; a non-success status never authenticates an endpoint.
    let result = unsafe {
        NtQueryInformationFile(
            HANDLE(file.as_raw_handle()),
            &mut status,
            (&raw mut info).cast(),
            size_of::<FILE_PIPE_LOCAL_INFORMATION>() as u32,
            FilePipeLocalInformation,
        )
    };
    result.0 == 0
        && status.Information == size_of::<FILE_PIPE_LOCAL_INFORMATION>()
        && info.NamedPipeType == FILE_PIPE_BYTE_STREAM_TYPE
        && info.NamedPipeEnd == FILE_PIPE_CLIENT_END
        && info.NamedPipeState == FILE_PIPE_CONNECTED_STATE
        && info.NamedPipeConfiguration == direction
}
