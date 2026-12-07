#[cfg(windows)]
mod identity;
#[cfg(any(windows, test))]
pub(crate) mod protocol;
#[cfg(windows)]
mod wire;

#[cfg(windows)]
mod win {
    use std::{
        ffi::OsStr,
        io,
        os::windows::io::{AsRawHandle, OwnedHandle},
        thread,
        time::{Duration, Instant},
    };

    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, HANDLE},
        System::Threading::{GetCurrentProcess, INFINITE, PROCESS_DUP_HANDLE, PROCESS_SYNCHRONIZE},
    };

    use super::{
        identity::{Install, pid, unauthorized},
        protocol::{Request, valid_pipe_name},
        wire,
    };
    use crate::{
        acl,
        capsule::Capsule,
        job::{self, parent_alive},
        launch::{self, WATCH_RIGHTS},
        native::{
            creation_time, duplicate, open_process, owned, parent_with_access, same_process, stage,
        },
        pipe,
        policy::invalid,
    };

    pub(crate) const ENV: &str = "ATD_WINDOWS_SANDBOX_BROKER";

    fn pipe_name(name: &OsStr) -> io::Result<&str> {
        name.to_str()
            .filter(|name| valid_pipe_name(name))
            .ok_or_else(|| invalid("invalid Windows sandbox broker pipe name"))
    }

    pub(crate) fn run(
        service_pid: &OsStr,
        service_created: &OsStr,
        name: &OsStr,
    ) -> io::Result<()> {
        let name = pipe_name(name)?;
        let service_pid = decimal::<u32>(service_pid)?;
        let service_created = decimal::<u64>(service_created)?;
        let install = Install::paths()?;
        job::require_independent()?;
        let service = stage(
            "open broker service",
            open_process(service_pid, PROCESS_SYNCHRONIZE),
        )?;
        let service_raw = service.as_raw_handle();
        if creation_time(service_raw)? != service_created {
            return Err(unauthorized());
        }
        let shell = install.service_shell(service_raw)?;
        let parent = parent_with_access(PROCESS_SYNCHRONIZE)?;
        if !same_process(shell.as_raw_handle(), parent.as_raw_handle()) {
            return Err(unauthorized());
        }
        stage("recover abandoned sandbox grants", acl::recover_abandoned())?;
        let socket = stage("bind Windows sandbox broker", pipe::server(name))?;
        let owners = [service_raw, shell.as_raw_handle()];
        while parent_alive(owners[0])? && parent_alive(owners[1])? {
            let connected = pipe::connect(&socket, &owners, INFINITE);
            if !parent_alive(owners[0])? || !parent_alive(owners[1])? {
                break;
            }
            connected?;
            if let Err(error) = respond(&socket, &install, &owners) {
                eprintln!("atd-sandbox-helper broker: {error}");
            }
            pipe::disconnect(&socket);
        }
        Ok(())
    }

    fn respond(socket: &OwnedHandle, install: &Install, owners: &[HANDLE; 2]) -> io::Result<()> {
        let wrapper_pid = pipe::client_pid(socket)?;
        let wrapper = open_process(wrapper_pid, PROCESS_SYNCHRONIZE | PROCESS_DUP_HANDLE)?;
        let wrapper_raw = wrapper.as_raw_handle();
        install.peer(wrapper_raw, owners[0])?;
        let cancel = [owners[0], owners[1], wrapper_raw];
        let request = wire::read_request(socket, &cancel)?;
        let request = Request::decode(&request)?;
        if request.wrapper_pid != wrapper_pid
            || request.wrapper_created != creation_time(wrapper_raw)?
        {
            return Err(unauthorized());
        }
        let result = create_guardian(&request, owners[0], wrapper_raw);
        match result {
            Ok(guardian) => wire::reply(socket, &cancel, Some(guardian)),
            Err(error) => {
                let _ = wire::reply(socket, &cancel, None);
                Err(error)
            }
        }
    }

    fn create_guardian(
        request: &Request<'_>,
        service: HANDLE,
        wrapper: HANDLE,
    ) -> io::Result<HANDLE> {
        if !parent_alive(service)? || !parent_alive(wrapper)? {
            return Err(unauthorized());
        }
        stage("recover abandoned sandbox grants", acl::recover_abandoned())?;
        let capsule = Capsule::open(request.capsule, service)?;
        if !parent_alive(service)? || !parent_alive(wrapper)? {
            return Err(unauthorized());
        }
        // SAFETY: GetCurrentProcess returns a pseudohandle valid in this broker.
        let broker = unsafe { GetCurrentProcess() };
        let guardian =
            launch::start_guardian(&capsule, request.ipc, service, wrapper, Some(broker))?;
        // The receiving wrapper gets only a query/wait handle to this exact guardian.
        duplicate(
            guardian.process.as_raw_handle(),
            wrapper,
            Some(WATCH_RIGHTS),
            false,
        )
    }

    pub(crate) fn request(
        name: &OsStr,
        capsule: &Capsule,
        ipc: bool,
        service: &OwnedHandle,
    ) -> io::Result<OwnedHandle> {
        let name = pipe_name(name)?;
        let install = Install::paths()?;
        let shell = install.service_shell(service.as_raw_handle())?;
        let socket = stage(
            "connect to the declared Windows sandbox broker",
            connect(name, service),
        )?;
        let broker = open_process(pipe::server_pid(&socket)?, PROCESS_SYNCHRONIZE)?;
        install.peer(broker.as_raw_handle(), shell.as_raw_handle())?;
        // SAFETY: GetCurrentProcess returns a pseudohandle valid in this wrapper.
        let current = unsafe { GetCurrentProcess() };
        let request = Request {
            ipc,
            wrapper_pid: pid(current),
            wrapper_created: creation_time(current)?,
            capsule: &capsule.id,
        };
        let cancel = [
            broker.as_raw_handle(),
            service.as_raw_handle(),
            shell.as_raw_handle(),
        ];
        let handle = owned(wire::call(&socket, &cancel, &request)?)?;
        if pid(handle.as_raw_handle()) == 0 {
            return Err(unauthorized());
        }
        Ok(handle)
    }

    fn connect(name: &str, service: &OwnedHandle) -> io::Result<OwnedHandle> {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match pipe::client(name) {
                Ok(pipe) => return Ok(pipe),
                Err(error)
                    if matches!(
                        error.raw_os_error().map(|code| code as u32),
                        Some(ERROR_FILE_NOT_FOUND | ERROR_PIPE_BUSY)
                    ) && Instant::now() < deadline
                        && parent_alive(service.as_raw_handle())? =>
                {
                    thread::sleep(Duration::from_millis(25));
                }
                Err(error) => return Err(error),
            }
        }
    }

    fn decimal<T: std::str::FromStr>(input: &OsStr) -> io::Result<T> {
        input
            .to_str()
            .filter(|input| !input.is_empty() && input.bytes().all(|byte| byte.is_ascii_digit()))
            .and_then(|input| input.parse().ok())
            .ok_or_else(|| invalid("sandbox broker requires decimal process identity"))
    }
}

#[cfg(windows)]
pub(crate) use win::{ENV, request, run};
