use std::{
    io::{self, Write},
    os::windows::io::{AsRawHandle, OwnedHandle},
    thread,
};

use windows_sys::Win32::{
    Foundation::{ERROR_BROKEN_PIPE, ERROR_NO_DATA, ERROR_PIPE_NOT_CONNECTED, HANDLE},
    System::Threading::{GetCurrentProcessId, GetProcessId, INFINITE, SetEvent},
};

use crate::{
    appcontainer::random_id,
    ipc_auth,
    job::{self, parent_alive},
    native::check,
    pipe::{self, BUFFER_BYTES, Direction, HANDSHAKE_MS, Transfer},
};

pub(crate) struct Relay {
    service: OwnedHandle,
    worker: OwnedHandle,
}

pub(crate) fn accept(
    control: &mut impl Write,
    key: &[u8; 32],
    service: HANDLE,
    cancel: &[HANDLE],
) -> io::Result<(Relay, OwnedHandle)> {
    let name = format!(r"\\.\pipe\Atd.Sandbox.{}", random_id()?);
    let endpoint = pipe::server(&name)?;
    writeln!(control, "ATD_SANDBOX_PIPE_READY={name}")?;
    pipe::connect(&endpoint, cancel, HANDSHAKE_MS)?;
    // SAFETY: service is an exact retained process handle with query rights.
    if unsafe { GetProcessId(service) } != pipe::client_pid(&endpoint)? || !parent_alive(service)? {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "sandbox IPC client is not the service process",
        ));
    }
    ipc_auth::authenticate(&endpoint, key, cancel)?;

    // Only this second pipe's anonymous-SQOS client end is inherited by the worker. The
    // authenticated service endpoint remains wholly in the trusted guardian.
    let worker_name = format!(r"\\.\pipe\Atd.Sandbox.Worker.{}", random_id()?);
    let worker = pipe::server(&worker_name)?;
    let endpoint_for_worker = pipe::client(&worker_name)?;
    pipe::connect(&worker, cancel, HANDSHAKE_MS)?;
    // SAFETY: GetCurrentProcessId returns the kernel ID of the process holding both endpoints.
    let our_pid = unsafe { GetCurrentProcessId() };
    if pipe::client_pid(&worker)? != our_pid || pipe::server_pid(&endpoint_for_worker)? != our_pid {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "sandbox worker pipe peer is not the guardian",
        ));
    }
    Ok((
        Relay {
            service: endpoint,
            worker,
        },
        endpoint_for_worker,
    ))
}

impl Relay {
    pub(crate) fn wait(
        self,
        worker: &OwnedHandle,
        owners: &[OwnedHandle],
        reap: impl FnOnce() -> io::Result<()>,
    ) -> io::Result<bool> {
        let (failed, stopped) = match pipe::event().and_then(|failed| Ok((failed, pipe::event()?)))
        {
            Ok(events) => events,
            Err(error) => {
                reap()?;
                return Err(error);
            }
        };
        thread::scope(|scope| {
            let inbound = thread::Builder::new().spawn_scoped(scope, || {
                let cancel = owners
                    .iter()
                    .chain([worker, &stopped])
                    .map(AsRawHandle::as_raw_handle)
                    .collect::<Vec<_>>();
                let result = pump(&self.service, &self.worker, &cancel);
                // SAFETY: The event is private and remains live until both threads join.
                unsafe { SetEvent(failed.as_raw_handle()) };
                result
            });
            let inbound = match inbound {
                Ok(thread) => thread,
                Err(error) => {
                    reap()?;
                    return Err(error);
                }
            };
            let outbound = thread::Builder::new().spawn_scoped(scope, || {
                let cancel = owners
                    .iter()
                    .chain([&stopped])
                    .map(AsRawHandle::as_raw_handle)
                    .collect::<Vec<_>>();
                let result = pump(&self.worker, &self.service, &cancel);
                if result.is_err() {
                    // SAFETY: The event is private and remains live until both threads join.
                    unsafe { SetEvent(failed.as_raw_handle()) };
                }
                result
            });

            let cancel = owners
                .iter()
                .map(AsRawHandle::as_raw_handle)
                .chain([failed.as_raw_handle()])
                .collect::<Vec<_>>();
            let (outbound, exit) = match outbound {
                Ok(thread) => (Some(thread), job::wait(worker.as_raw_handle(), &cancel)),
                Err(error) => (None, Err(error)),
            };
            let reaped = reap();
            let not_draining = !matches!(exit, Ok(true)) || reaped.is_err();
            if not_draining {
                // SAFETY: The event is private and both threads still hold live borrows.
                check(unsafe { SetEvent(stopped.as_raw_handle()) })?;
            }
            let in_result = inbound
                .join()
                .map_err(|_| io::Error::other("sandbox IPC input thread failed"))?;
            let out_result = outbound
                .map(|thread| {
                    thread
                        .join()
                        .map_err(|_| io::Error::other("sandbox IPC output thread failed"))
                })
                .transpose()?;
            reaped?;
            let completed = exit?;
            let out_result = out_result.expect("outbound pipe relay started");
            if completed {
                out_result?;
            } else if owners
                .iter()
                .all(|owner| parent_alive(owner.as_raw_handle()).unwrap_or(false))
            {
                in_result?;
                out_result?;
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "sandbox IPC service endpoint closed",
                ));
            }
            Ok(completed)
        })
    }
}

fn pump(source: &OwnedHandle, destination: &OwnedHandle, cancel: &[HANDLE]) -> io::Result<()> {
    let reader = Transfer::new(source, cancel)?;
    let writer = Transfer::new(destination, cancel)?;
    let mut buffer = vec![0; BUFFER_BYTES];
    loop {
        match reader.once(&mut buffer, Direction::Read, INFINITE) {
            Ok(0) => return Ok(()),
            Ok(size) => writer.exact(&mut buffer[..size], Direction::Write, HANDSHAKE_MS)?,
            Err(error) if pipe_closed(&error) => return Ok(()),
            Err(error) => return Err(error),
        }
    }
}

fn pipe_closed(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error().map(|code| code as u32),
        Some(ERROR_BROKEN_PIPE | ERROR_NO_DATA | ERROR_PIPE_NOT_CONNECTED)
    )
}
