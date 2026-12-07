use std::{fs::File, io, os::windows::io::AsRawHandle};

use windows::{
    Wdk::Storage::FileSystem::{
        FILE_PIPE_BYTE_STREAM_TYPE, FILE_PIPE_CLIENT_END, FILE_PIPE_CONNECTED_STATE,
        FILE_PIPE_INBOUND, FILE_PIPE_LOCAL_INFORMATION, FILE_PIPE_OUTBOUND, FileNameInformation,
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
    pipe, stdio_pair,
};

pub use super::stdio_pair::ClientOpener;

#[derive(Debug)]
pub struct BrowserStdio {
    pub input: File,
    pub output: File,
}

impl BrowserStdio {
    pub fn inherit(browser: &HeldProcess, vendor: &str) -> io::Result<Self> {
        browser.ensure_live()?;
        let result = Self {
            input: duplicate(STD_INPUT_HANDLE)?,
            output: duplicate(STD_OUTPUT_HANDLE)?,
        };
        result.verify(browser, vendor)?;
        Ok(result)
    }

    pub fn verify(&self, browser: &HeldProcess, vendor: &str) -> io::Result<[ClientOpener; 2]> {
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
        verify_server(&self.input, FILE_PIPE_OUTBOUND, browser.pid)?;
        verify_server(&self.output, FILE_PIPE_INBOUND, browser.pid)?;
        let openers = stdio_pair::verify_openers(
            [
                pipe::peer_pid(&self.input, false),
                pipe::peer_pid(&self.output, false),
            ],
            browser.pid,
            vendor,
            || matching_kernel_names(&self.input, &self.output),
        )?;
        browser.ensure_live()?;
        Ok(openers)
    }
}

fn verify_server(file: &File, direction: u32, browser_pid: u32) -> io::Result<()> {
    if !connected_client(file, direction) || pipe::peer_pid(file, true)? != browser_pid {
        return Err(denied());
    }
    Ok(())
}

fn matching_kernel_names(input: &File, output: &File) -> bool {
    match (kernel_name(input), kernel_name(output)) {
        (Some(input), Some(output)) => stdio_pair::matches(input.name(), output.name()),
        _ => false,
    }
}

#[repr(C)]
struct KernelName {
    byte_len: u32,
    name: [u16; 64],
}

impl KernelName {
    fn name(&self) -> &[u16] {
        &self.name[..self.byte_len as usize / size_of::<u16>()]
    }
}

fn kernel_name(file: &File) -> Option<KernelName> {
    let mut info = KernelName {
        byte_len: 0,
        name: [0; 64],
    };
    let mut status = IO_STATUS_BLOCK::default();
    // SAFETY: FileNameInformation does not require additional handle access. The name
    // comes from the already held connected client endpoint's kernel file object.
    let result = unsafe {
        NtQueryInformationFile(
            HANDLE(file.as_raw_handle()),
            &mut status,
            (&raw mut info).cast(),
            size_of::<KernelName>() as u32,
            FileNameInformation,
        )
    };
    let len = info.byte_len as usize;
    (result.0 == 0
        && len > 0
        && len.is_multiple_of(size_of::<u16>())
        && len <= size_of_val(&info.name)
        && status.Information >= size_of::<u32>() + len
        && status.Information <= size_of::<KernelName>())
    .then_some(info)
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
