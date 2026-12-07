use super::activation_inbox::{Control, Inbox, Sender};
use atd_explorer_ext::{
    handoff::{Identity, Peer, Transport, client_peer, send},
    protocol::{Command, Frame, Ticket},
};
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{
            CloseHandle, ERROR_ALREADY_EXISTS, ERROR_NO_DATA, ERROR_PIPE_CONNECTED,
            ERROR_PIPE_LISTENING, GetLastError, HANDLE, HLOCAL, LocalFree,
        },
        Security::{Authorization::*, *},
        Storage::FileSystem::{
            FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX, ReadFile, WriteFile,
        },
        System::{Pipes::*, Threading::*},
    },
    core::HSTRING,
};

struct Owned(HANDLE);
impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: Only valid, owned kernel handles are wrapped.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

struct LocalAllocation(HLOCAL);
impl Drop for LocalAllocation {
    fn drop(&mut self) {
        // SAFETY: The security conversion APIs allocate with LocalAlloc.
        unsafe { LocalFree(Some(self.0)) };
    }
}

pub struct Instance {
    _mutex: Owned,
    inbox: Inbox<Ticket>,
    stop: Arc<AtomicBool>,
}

impl Drop for Instance {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

pub fn claim(activation: Option<&Command>) -> Result<Option<Instance>, String> {
    let Identity { sid, pipe, mutex } = Identity::current()?;
    let image = std::env::current_exe()
        .and_then(|path| path.canonicalize())
        .map_err(|e| e.to_string())?;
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
        let guard = Owned(
            CreateMutexW(Some(&attrs), false, &HSTRING::from(mutex)).map_err(|e| e.to_string())?,
        );
        if GetLastError() == ERROR_ALREADY_EXISTS {
            if let Some(command) = activation {
                let identity = Identity { sid, pipe, mutex };
                if send(&identity, &image, command, Duration::from_secs(3))? == Transport::Absent {
                    return Err("The first Atd instance did not accept the activation.".into());
                }
            }
            return Ok(None);
        }
        let listener = CreateNamedPipeW(
            &HSTRING::from(pipe),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            4096,
            4096,
            250,
            Some(&attrs),
        );
        if listener.is_invalid() {
            return Err(windows::core::Error::from_thread().to_string());
        }
        let handle = OwnedHandle::from_raw_handle(listener.0);
        Instance::start(guard, handle, image).map(Some)
    }
}

impl Instance {
    fn start(guard: Owned, pipe: OwnedHandle, image: PathBuf) -> Result<Self, String> {
        let (send, inbox) = Inbox::open();
        let stop = Arc::new(AtomicBool::new(false));
        let closing = stop.clone();
        std::thread::Builder::new()
            .name("atd-shell-activation".into())
            .spawn(move || {
                let mut listener = Listener {
                    pipe,
                    image,
                    frame: Frame::default(),
                    connected: None,
                    acknowledged: false,
                    peer: None,
                };
                while !closing.load(Ordering::Acquire) {
                    listener.poll(&send);
                    let milliseconds = if listener.connected.is_some() { 1 } else { 8 };
                    std::thread::sleep(Duration::from_millis(milliseconds));
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            _mutex: guard,
            inbox,
            stop,
        })
    }

    pub(super) fn take_control(&self) -> Option<Control> {
        self.inbox.take_control()
    }

    pub(super) fn take_import(&self) -> Option<Ticket> {
        self.inbox.take_import()
    }
}

struct Listener {
    pipe: OwnedHandle,
    image: PathBuf,
    frame: Frame,
    connected: Option<Instant>,
    acknowledged: bool,
    peer: Option<Peer>,
}

impl Listener {
    fn poll(&mut self, send: &Sender<Ticket>) {
        let pipe = HANDLE(self.pipe.as_raw_handle());
        // SAFETY: This reader thread exclusively owns the nonblocking pipe and all its buffers.
        unsafe {
            if self.connected.is_none() {
                if let Err(error) = ConnectNamedPipe(pipe, None) {
                    if error.code() == ERROR_PIPE_LISTENING.to_hresult() {
                        return;
                    }
                    if error.code() != ERROR_PIPE_CONNECTED.to_hresult() {
                        self.reset();
                        return;
                    }
                }
                self.connected = Some(Instant::now());
            }
            let expired = self
                .connected
                .is_some_and(|start| start.elapsed() >= Duration::from_secs(2));
            if self.acknowledged {
                // A disconnect discards unread output. Leave the ACK available until the
                // client reads it and closes its endpoint.
                if expired
                    || self.peer.as_ref().is_none_or(|peer| !peer.is_alive())
                    || PeekNamedPipe(pipe, None, 0, None, None, None).is_err()
                {
                    self.reset();
                }
                return;
            }
            let mut data = [0; 4096];
            let mut length = 0;
            let outcome = match ReadFile(pipe, Some(&mut data), Some(&mut length), None) {
                Ok(()) if length > 0 => self.frame.push(&data[..length as usize]),
                Err(error) if error.code() == ERROR_NO_DATA.to_hresult() && !expired => None,
                _ => {
                    self.reset();
                    return;
                }
            };
            if let Some(outcome) = outcome {
                let accepted = outcome.is_ok_and(|command| {
                    let signed = !matches!(command, Command::ShowPanel);
                    self.peer = client_peer(pipe, &self.image, signed);
                    self.peer.as_ref().is_some_and(Peer::is_alive)
                        && match command {
                            Command::ShowPanel => send.control.try_send(Control::ShowPanel).is_ok(),
                            Command::WidgetBoard => {
                                send.control.try_send(Control::WidgetBoard).is_ok()
                            }
                            Command::AddFiles { ticket } => send.imports.try_send(ticket).is_ok(),
                        }
                });
                let _ = WriteFile(pipe, Some(&[u8::from(accepted)]), None, None);
                self.acknowledged = true;
                self.connected = Some(Instant::now());
            } else if expired {
                self.reset();
            }
        }
    }

    fn reset(&mut self) {
        self.frame = Frame::default();
        self.connected = None;
        self.acknowledged = false;
        self.peer.take();
        // SAFETY: This thread owns the listener and its connected pipe instance.
        let _ = unsafe { DisconnectNamedPipe(HANDLE(self.pipe.as_raw_handle())) };
    }
}

#[cfg(test)]
mod native_tests;
