use ai_win_core::supervisor::activation::{ActivationFrame, show_frame};
use sha2::{Digest, Sha256};
use std::{
    cell::{Cell, RefCell},
    fs::OpenOptions,
    io::Write,
    path::Path,
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{
            CloseHandle, ERROR_ALREADY_EXISTS, ERROR_NO_DATA, ERROR_PIPE_CONNECTED,
            ERROR_PIPE_LISTENING, GetLastError, HANDLE, HLOCAL, LocalFree,
        },
        Security::{Authorization::*, *},
        Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_INBOUND, ReadFile},
        System::{Pipes::*, Threading::*},
    },
    core::{HSTRING, PWSTR},
};

struct Owned(HANDLE);
impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: Only valid, owned kernel handles are wrapped.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct LocalAllocation(HLOCAL);
impl Drop for LocalAllocation {
    fn drop(&mut self) {
        // SAFETY: The security conversion APIs allocate with LocalAlloc.
        unsafe {
            LocalFree(Some(self.0));
        }
    }
}

fn sid() -> windows::core::Result<String> {
    // SAFETY: Token information is queried into an aligned buffer sized by the first call.
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)?;
        let token = Owned(token);
        let mut bytes = 0;
        let _ = GetTokenInformation(token.0, TokenUser, None, 0, &mut bytes);
        if bytes == 0 {
            return Err(windows::core::Error::from_thread());
        }
        let mut buf = vec![0usize; (bytes as usize).div_ceil(size_of::<usize>())];
        GetTokenInformation(
            token.0,
            TokenUser,
            Some(buf.as_mut_ptr().cast()),
            bytes,
            &mut bytes,
        )?;
        let user = &*(buf.as_ptr().cast::<TOKEN_USER>());
        let mut output = PWSTR::null();
        ConvertSidToStringSidW(user.User.Sid, &mut output)?;
        let _allocation = LocalAllocation(HLOCAL(output.as_ptr().cast()));
        output.to_string().map_err(|_| {
            windows::core::Error::from_hresult(windows::Win32::Foundation::E_INVALIDARG)
        })
    }
}

pub struct Instance {
    _mutex: Owned,
    read: RefCell<ActivationFrame>,
    pipe: Owned,
    connected: Cell<Option<Instant>>,
}

pub fn claim() -> Result<Option<Instance>, String> {
    let sid = sid().map_err(|e| e.to_string())?;
    let hash = format!("{:x}", Sha256::digest(sid.as_bytes()));
    let (flavor, name) = if cfg!(debug_assertions) {
        ("dev", r"Local\com.junerdd.ai.dev.instance")
    } else {
        ("release", r"Local\com.junerdd.ai.instance")
    };
    let pipe_name = format!(r"\\.\pipe\atd-shell-{flavor}-{}", &hash[..24]);
    // SAFETY: DACL and UTF-16 strings live through both object creation calls.
    unsafe {
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            &HSTRING::from(format!("D:P(A;;GA;;;{sid})")),
            SDDL_REVISION_1,
            &mut descriptor,
            None,
        )
        .map_err(|e| e.to_string())?;
        let _allocation = LocalAllocation(HLOCAL(descriptor.0));
        let attrs = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: false.into(),
        };
        let mutex = Owned(
            CreateMutexW(Some(&attrs), false, &HSTRING::from(name)).map_err(|e| e.to_string())?,
        );
        if GetLastError() == ERROR_ALREADY_EXISTS {
            wake(Path::new(&pipe_name))?;
            return Ok(None);
        }
        let pipe = CreateNamedPipeW(
            &HSTRING::from(pipe_name),
            PIPE_ACCESS_INBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            0,
            4096,
            250,
            Some(&attrs),
        );
        if pipe.is_invalid() {
            return Err(windows::core::Error::from_thread().to_string());
        }
        Ok(Some(Instance {
            _mutex: mutex,
            read: RefCell::default(),
            pipe: Owned(pipe),
            connected: Cell::new(None),
        }))
    }
}

fn wake(path: &Path) -> Result<(), String> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::{SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT};
    let until = Instant::now() + Duration::from_secs(3);
    loop {
        // The client cannot be impersonated by a pipe server, including during a bootstrap race.
        match OpenOptions::new()
            .write(true)
            .security_qos_flags((SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION).0)
            .open(path)
        {
            Ok(mut stream) => {
                return stream.write_all(&show_frame()).map_err(|e| e.to_string());
            }
            Err(e) if Instant::now() >= until => {
                return Err(format!(
                    "The first instance did not accept the activation: {e}"
                ));
            }
            Err(_) => thread::sleep(Duration::from_millis(40)),
        }
    }
}

impl Instance {
    pub fn take_show_panel(&self) -> bool {
        // SAFETY: The single STA owns this persistent non-blocking pipe and its read buffer.
        unsafe {
            if self.connected.get().is_none() {
                if let Err(e) = ConnectNamedPipe(self.pipe.0, None) {
                    if e.code() == ERROR_PIPE_LISTENING.to_hresult() {
                        return false;
                    }
                    if e.code() != ERROR_PIPE_CONNECTED.to_hresult() {
                        let _ = DisconnectNamedPipe(self.pipe.0);
                        return false;
                    }
                }
                self.connected.set(Some(Instant::now()));
            }
            let mut data = [0; 4096];
            let mut bytes = 0;
            let read = ReadFile(self.pipe.0, Some(&mut data), Some(&mut bytes), None);
            let outcome = match read {
                Ok(()) if bytes > 0 => self.read.borrow_mut().push(&data[..bytes as usize]),
                Err(e) if e.code() == ERROR_NO_DATA.to_hresult() => None,
                _ => Some(false),
            };
            if outcome.is_none()
                && self
                    .connected
                    .get()
                    .is_some_and(|t| t.elapsed() < Duration::from_secs(2))
            {
                return false;
            }
            self.read.take();
            self.connected.set(None);
            let _ = DisconnectNamedPipe(self.pipe.0);
            outcome == Some(true)
        }
    }
}
