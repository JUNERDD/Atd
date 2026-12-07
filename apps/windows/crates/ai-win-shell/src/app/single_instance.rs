mod pipe;

use super::activation_inbox::{Control, Inbox, Sender};
use ai_win_core::explorer_protocol::{Command, Frame, Ticket};
use ai_win_platform::pipe::{OwnerSecurityAttributes, ServerPipeOptions, create_owner_pipe};
use atd_install::transition::InstanceIdentity;
use pipe::{Peer, Transport, client_peer, send};
use std::{
    os::windows::io::{AsRawHandle, OwnedHandle},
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
            ERROR_PIPE_LISTENING, GetLastError, HANDLE,
        },
        Storage::FileSystem::{ReadFile, WriteFile},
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
    let identity = InstanceIdentity::current()?;
    let image = std::env::current_exe()
        .and_then(|path| path.canonicalize())
        .map_err(|e| e.to_string())?;
    let security = OwnerSecurityAttributes::for_sid(&identity.sid).map_err(|e| e.to_string())?;
    // SAFETY: DACL and UTF-16 mutex name remain live across CreateMutexW.
    let (guard, exists) = unsafe {
        let guard = Owned(
            CreateMutexW(
                Some(security.attributes()),
                false,
                &HSTRING::from(identity.mutex),
            )
            .map_err(|e| e.to_string())?,
        );
        (guard, GetLastError() == ERROR_ALREADY_EXISTS)
    };
    if exists {
        if let Some(command) = activation
            && send(&identity, &image, command, Duration::from_secs(3))? == Transport::Absent
        {
            return Err("The first Atd instance did not accept the activation.".into());
        }
        return Ok(None);
    }
    let handle = create_owner_pipe(
        &identity.pipe,
        &identity.sid,
        ServerPipeOptions {
            first_instance: true,
            overlapped: false,
            nonblocking: true,
            max_instances: 1,
            out_buffer_size: 4096,
            in_buffer_size: 4096,
            default_timeout_ms: 250,
        },
    )
    .map_err(|e| e.to_string())?;
    Instance::start(guard, handle, image).map(Some)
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
