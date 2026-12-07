//! Owner-only SDDL (`D:P(A;;GA;;;<sid>)`) `SECURITY_ATTRIBUTES` RAII wrapper,
//! `PIPE_REJECT_REMOTE_CLIENTS` named pipe server construction, and peer process verification.

/// Formats a protected DACL granting Generic All exclusively to `sid`.
pub fn owner_sddl(sid: &str) -> String {
    format!("D:P(A;;GA;;;{sid})")
}

#[cfg(windows)]
mod win {
    use std::{
        fs::File,
        io,
        os::windows::io::{AsRawHandle, OwnedHandle},
        path::Path,
    };
    use windows::{
        Win32::{
            Foundation::{
                ERROR_NO_DATA, ERROR_PIPE_CONNECTED, ERROR_PIPE_LISTENING, HANDLE, HLOCAL,
                LocalFree,
            },
            Security::{Authorization::*, *},
            Storage::FileSystem::{
                FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX,
            },
            System::Pipes::*,
        },
        core::HSTRING,
    };

    use super::owner_sddl;
    use crate::identity::{
        HeldProcess, current_sid, denied, final_nt_name, hold_image, io_error, own, same_name,
    };

    /// RAII wrapper holding a `LocalAlloc`-backed owner-only `SECURITY_ATTRIBUTES` descriptor.
    #[derive(Debug)]
    pub struct OwnerSecurityAttributes {
        descriptor: PSECURITY_DESCRIPTOR,
        attributes: SECURITY_ATTRIBUTES,
    }

    impl OwnerSecurityAttributes {
        pub fn for_sid(sid: &str) -> io::Result<Self> {
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            // SAFETY: Converts a NUL-terminated SDDL string into a LocalAlloc descriptor owned by Self.
            unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    &HSTRING::from(owner_sddl(sid)),
                    SDDL_REVISION_1,
                    &mut descriptor,
                    None,
                )
                .map_err(io_error)?;
            }
            let attributes = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor.0,
                bInheritHandle: false.into(),
            };
            Ok(Self {
                descriptor,
                attributes,
            })
        }

        pub fn for_current_user() -> io::Result<Self> {
            Self::for_sid(&current_sid()?)
        }

        pub fn attributes(&self) -> &SECURITY_ATTRIBUTES {
            &self.attributes
        }
    }

    impl Drop for OwnerSecurityAttributes {
        fn drop(&mut self) {
            if !self.descriptor.0.is_null() {
                // SAFETY: The security descriptor was allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
                unsafe {
                    let _ = LocalFree(Some(HLOCAL(self.descriptor.0)));
                }
            }
        }
    }

    /// Server creation options for [`create_owner_pipe`].
    #[derive(Clone, Copy, Debug)]
    pub struct ServerPipeOptions {
        pub first_instance: bool,
        pub overlapped: bool,
        pub nonblocking: bool,
        pub max_instances: u32,
        pub out_buffer_size: u32,
        pub in_buffer_size: u32,
        pub default_timeout_ms: u32,
    }

    /// Creates a byte-mode duplex named pipe protected by owner-only SDDL and `PIPE_REJECT_REMOTE_CLIENTS`.
    pub fn create_owner_pipe(
        name: &str,
        sid: &str,
        options: ServerPipeOptions,
    ) -> io::Result<OwnedHandle> {
        let security = OwnerSecurityAttributes::for_sid(sid)?;
        let mut open_mode = PIPE_ACCESS_DUPLEX;
        if options.first_instance {
            open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
        }
        if options.overlapped {
            open_mode |= FILE_FLAG_OVERLAPPED;
        }
        let mut pipe_mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_REJECT_REMOTE_CLIENTS;
        if options.nonblocking {
            pipe_mode |= PIPE_NOWAIT;
        } else {
            pipe_mode |= PIPE_WAIT;
        }
        // SAFETY: `security` and `name` remain live across `CreateNamedPipeW`; `own` checks `INVALID_HANDLE_VALUE`.
        unsafe {
            let raw = CreateNamedPipeW(
                &HSTRING::from(name),
                open_mode,
                pipe_mode,
                options.max_instances,
                options.out_buffer_size,
                options.in_buffer_size,
                options.default_timeout_ms,
                Some(security.attributes()),
            );
            own(raw)
        }
    }

    /// Polls a `PIPE_NOWAIT` server pipe for an incoming connection, resetting `ERROR_NO_DATA`.
    pub fn accept_nonblocking(pipe: HANDLE) -> io::Result<bool> {
        // SAFETY: Nonblocking server pipe handle queried synchronously without OVERLAPPED.
        unsafe {
            match ConnectNamedPipe(pipe, None) {
                Ok(()) => Ok(false),
                Err(e) if e.code() == ERROR_PIPE_CONNECTED.to_hresult() => Ok(true),
                Err(e) if e.code() == ERROR_PIPE_LISTENING.to_hresult() => Ok(false),
                Err(e) if e.code() == ERROR_NO_DATA.to_hresult() => {
                    DisconnectNamedPipe(pipe).map_err(io_error)?;
                    Ok(false)
                }
                Err(e) => Err(io_error(e)),
            }
        }
    }

    pub fn client_pid(pipe: HANDLE) -> io::Result<u32> {
        let mut pid = 0;
        // SAFETY: Connected server pipe handle with writable local PID slot.
        unsafe { GetNamedPipeClientProcessId(pipe, &mut pid) }.map_err(io_error)?;
        Ok(pid)
    }

    pub fn server_pid(pipe: HANDLE) -> io::Result<u32> {
        let mut pid = 0;
        // SAFETY: Connected client pipe handle with writable local PID slot.
        unsafe { GetNamedPipeServerProcessId(pipe, &mut pid) }.map_err(io_error)?;
        Ok(pid)
    }

    pub fn peer_pid(file: &File, server: bool) -> io::Result<u32> {
        let raw = HANDLE(file.as_raw_handle());
        if server {
            server_pid(raw)
        } else {
            client_pid(raw)
        }
    }

    /// Opens and pins the peer process of `pipe` for the current user, re-confirming the pipe's
    /// PID after opening the process handle and matching its NT image path against `expected_image`.
    pub fn verify_same_user_peer(
        pipe: HANDLE,
        server: bool,
        expected_image: &Path,
    ) -> io::Result<HeldProcess> {
        let sid = current_sid()?;
        let pid = if server {
            server_pid(pipe)?
        } else {
            client_pid(pipe)?
        };
        let peer = HeldProcess::open_same_user(pid, &sid)?;
        let expected_file = hold_image(expected_image)?;
        if !same_name(&final_nt_name(&peer.file)?, &final_nt_name(&expected_file)?) {
            return Err(denied());
        }
        let confirmed = if server {
            server_pid(pipe)?
        } else {
            client_pid(pipe)?
        };
        if confirmed != pid {
            return Err(denied());
        }
        peer.ensure_live()?;
        Ok(peer)
    }
}

#[cfg(windows)]
pub use win::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_protected_owner_only_sddl() {
        assert_eq!(owner_sddl("S-1-5-21-42"), "D:P(A;;GA;;;S-1-5-21-42)");
    }
}
