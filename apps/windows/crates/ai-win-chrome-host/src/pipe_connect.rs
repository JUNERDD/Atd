use super::identity::io_error;
use std::{
    fs::{File, OpenOptions},
    io,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{ERROR_PIPE_BUSY, HANDLE},
    Storage::FileSystem::{SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT},
    System::Pipes::{PIPE_NOWAIT, PIPE_READMODE_BYTE, SetNamedPipeHandleState},
};
const POLL: Duration = Duration::from_millis(15);
pub fn connect(name: &str) -> io::Result<File> {
    let until = Instant::now() + Duration::from_secs(2);
    loop {
        let result = OpenOptions::new()
            .read(true)
            .write(true)
            .security_qos_flags((SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION).0)
            .open(name);
        if result
            .as_ref()
            .is_err_and(|e| e.raw_os_error() == Some(ERROR_PIPE_BUSY.0 as i32))
            && Instant::now() < until
        {
            std::thread::sleep(POLL);
            continue;
        }
        let file = result?;
        let mode = PIPE_NOWAIT | PIPE_READMODE_BYTE;
        // SAFETY: The client handle is live and the mode remains readable for the call.
        unsafe { SetNamedPipeHandleState(HANDLE(file.as_raw_handle()), Some(&mode), None, None) }
            .map_err(io_error)?;
        return Ok(file);
    }
}
