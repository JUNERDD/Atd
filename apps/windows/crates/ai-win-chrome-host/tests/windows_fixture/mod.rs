use ai_win_chrome_host::{identity, pipe};
use std::{
    fs::File,
    io,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
use windows::{
    Win32::{
        Foundation::{HLOCAL, LocalFree},
        Security::{Authorization::*, *},
        Storage::FileSystem::*,
        System::Pipes::*,
    },
    core::HSTRING,
};

pub fn named_pair(browser_writes: bool) -> io::Result<(File, File)> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let sid = identity::current_sid()?;
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let pipe_name = HSTRING::from(format!(
        "{}-stdio-fixture-{}-{}-{nonce}",
        pipe::name(&sid),
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let direction = if browser_writes {
        PIPE_ACCESS_OUTBOUND
    } else {
        PIPE_ACCESS_INBOUND
    };
    let access = if browser_writes {
        FILE_READ_DATA
    } else {
        FILE_WRITE_DATA
    };
    // SAFETY: This is a uniquely named local fixture pipe. Its descriptor and pointers live
    // throughout the calls, and the returned ends are owned independently.
    unsafe {
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            &HSTRING::from(pipe::descriptor(&sid)),
            SDDL_REVISION_1,
            &mut descriptor,
            None,
        )
        .map_err(identity::io_error)?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: false.into(),
        };
        let server = identity::own(CreateNamedPipeW(
            &pipe_name,
            direction | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            4096,
            4096,
            100,
            Some(&attributes),
        ));
        LocalFree(Some(HLOCAL(descriptor.0)));
        let server = server?;
        // Match LaunchNativeExeDirectly's data-only client rights.
        let client = CreateFileW(
            &pipe_name,
            (access | SYNCHRONIZE).0,
            FILE_SHARE_MODE(0),
            None,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            None,
        )
        .map_err(identity::io_error)?;
        Ok((File::from(server), File::from(identity::own(client)?)))
    }
}
