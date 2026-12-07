use std::{
    fs::File,
    io,
    os::windows::io::{AsRawHandle, OwnedHandle},
};

use windows_sys::Win32::{
    Foundation::{HANDLE, INVALID_HANDLE_VALUE},
    Storage::FileSystem::{
        FILE_APPEND_DATA, FILE_TYPE_CHAR, FILE_TYPE_DISK, GetFileType, SYNCHRONIZE,
    },
};

use crate::native::inherit;

pub(crate) struct Stdio {
    streams: [OwnedHandle; 3],
    pipe: Option<OwnedHandle>,
}

impl Stdio {
    pub(crate) fn new(
        stdout: &File,
        stderr: &File,
        pipe: Option<&OwnedHandle>,
    ) -> io::Result<Self> {
        let stdin = File::open(r"\\.\NUL")?;
        for output in [stdout, stderr] {
            // SAFETY: Both files are retained handles verified by the capsule.
            if unsafe { GetFileType(output.as_raw_handle()) } != FILE_TYPE_DISK {
                return Err(io::Error::other("sandbox output must use ordinary files"));
            }
        }
        // SAFETY: stdin is a retained handle and is expected to refer to the NUL device.
        if unsafe { GetFileType(stdin.as_raw_handle()) } != FILE_TYPE_CHAR {
            return Err(io::Error::other(
                "sandbox NUL handle has an unexpected type",
            ));
        }
        Ok(Self {
            streams: [
                inherit(stdin.as_raw_handle(), None)?,
                inherit(stdout.as_raw_handle(), Some(FILE_APPEND_DATA | SYNCHRONIZE))?,
                inherit(stderr.as_raw_handle(), Some(FILE_APPEND_DATA | SYNCHRONIZE))?,
            ],
            pipe: pipe
                .map(|pipe| inherit(pipe.as_raw_handle(), None))
                .transpose()?,
        })
    }

    pub(crate) fn raw(&self, fd: usize) -> HANDLE {
        if fd == 3 {
            self.pipe
                .as_ref()
                .map_or(INVALID_HANDLE_VALUE, AsRawHandle::as_raw_handle)
        } else {
            self.streams[fd].as_raw_handle()
        }
    }

    pub(crate) fn allowlist(&self) -> impl Iterator<Item = HANDLE> + '_ {
        self.streams
            .iter()
            .chain(&self.pipe)
            .map(AsRawHandle::as_raw_handle)
    }

    pub(crate) fn crt_block(&self) -> Vec<u8> {
        // CRT descriptor metadata: count, per-fd flags, and packed pointer-sized handles.
        const FLAGS: [u8; 4] = [0x41, 0x01, 0x01, 0x09]; // FOPEN; FDEV for NUL, FPIPE for fd 3.
        let count = 3 + usize::from(self.pipe.is_some());
        let mut metadata = Vec::new();
        metadata.extend_from_slice(&(count as u32).to_ne_bytes());
        metadata.extend_from_slice(&FLAGS[..count]);
        for index in 0..count {
            metadata.extend_from_slice(&(self.raw(index) as usize).to_ne_bytes());
        }
        metadata
    }
}
