use std::{
    ffi::{OsStr, OsString},
    io,
    os::windows::io::{AsRawHandle, OwnedHandle},
    path::Path,
};

use windows_sys::Win32::{
    Foundation::HANDLE,
    System::Threading::{
        GetCurrentProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    },
};

use crate::{
    acl, broker,
    capsule::Capsule,
    job, launch_worker,
    native::{inherit, owned, parent_with_access, same_process, stage},
    policy::{Mode, invalid},
    process::{self, Child, Startup},
    stdio::Stdio,
};

pub(crate) const OWNER_EXITED: u32 = 125;
pub(crate) const WATCH_RIGHTS: u32 = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;

pub(crate) fn supervise(path: &Path, ipc: bool) -> io::Result<u32> {
    let capsule = stage(
        "open private sandbox launch capsule",
        Capsule::from_path(path),
    )?;
    let service = stage(
        "identify service process",
        parent_with_access(PROCESS_SYNCHRONIZE),
    )?;
    let guardian = if let Some(name) = std::env::var_os(broker::ENV) {
        broker::request(name.as_os_str(), &capsule, ipc, &service)?
    } else {
        if capsule.policy()?.mode == Mode::Appcontainer {
            job::require_independent()?;
        }
        // SAFETY: GetCurrentProcess returns the calling process pseudohandle.
        let wrapper = unsafe { GetCurrentProcess() };
        start_guardian(&capsule, ipc, service.as_raw_handle(), wrapper, None)?.process
    };
    if job::wait(guardian.as_raw_handle(), &[service.as_raw_handle()])? {
        let code = process::exit_code(&guardian)?;
        if !capsule.finished()? {
            eprintln!("atd-sandbox-helper: guardian stopped before cleanup (exit {code})");
            stage("recover abandoned sandbox grants", acl::recover_abandoned())?;
            capsule.mark("guardian.done")?;
            return Ok(if code == 0 { 70 } else { code });
        }
        Ok(code)
    } else {
        // The guardian retains the same service handle and will reap the worker before cleanup.
        Ok(OWNER_EXITED)
    }
}

pub(crate) fn start_guardian(
    capsule: &Capsule,
    ipc: bool,
    service: HANDLE,
    wrapper: HANDLE,
    broker: Option<HANDLE>,
) -> io::Result<Child> {
    let owners = [Some(service), Some(wrapper), broker]
        .into_iter()
        .flatten()
        .map(|handle| inherit(handle, Some(WATCH_RIGHTS)))
        .collect::<io::Result<Vec<_>>>()?;
    let mut command = vec![
        std::env::current_exe()?.into_os_string(),
        "run-guarded".into(),
        capsule.id.as_str().into(),
        if ipc { "1" } else { "0" }.into(),
    ];
    command.extend(
        owners
            .iter()
            .map(|owner| OsString::from((owner.as_raw_handle() as usize).to_string())),
    );
    let stdout = capsule.output("stdout")?;
    let stderr = capsule.output("stderr")?;
    let stdio = Stdio::new(&stdout, &stderr, None)?;
    capsule.mark("guardian.started")?;
    let result = stage(
        "create sandbox guardian",
        process::create(
            &command,
            Startup {
                stdio: &stdio,
                cwd: None,
                env: None,
                job: None,
                capabilities: None,
                extra_handles: &owners,
                flags: 0,
            },
        ),
    );
    if result.is_err() {
        capsule.mark("guardian.done")?;
    }
    result
}

pub(crate) fn run_guarded(id: &OsStr, ipc: &OsStr, handles: &[OsString]) -> io::Result<u32> {
    if !(2..=3).contains(&handles.len()) || !(ipc == "0" || ipc == "1") {
        return Err(invalid("invalid sandbox guardian startup"));
    }
    let capsule = Capsule::open(id.to_str().ok_or_else(|| invalid("invalid launch ID"))?)?;
    capsule.verify_started()?;
    let owners = handles
        .iter()
        .map(|raw| {
            let raw = raw
                .to_str()
                .and_then(|value| value.parse::<usize>().ok())
                .filter(|value| *value > 0 && *value < isize::MAX as usize)
                .ok_or_else(|| invalid("invalid inherited sandbox owner handle"))?;
            owned(raw as HANDLE)
        })
        .collect::<io::Result<Vec<_>>>()?;
    let outcome = (|| {
        let parent = parent_with_access(PROCESS_SYNCHRONIZE)?;
        if !same_process(
            parent.as_raw_handle(),
            owners.last().expect("verified owner list").as_raw_handle(),
        ) {
            return Err(invalid(
                "sandbox guardian did not inherit its actual parent",
            ));
        }
        if all_alive(&owners)? {
            launch_worker::run(&capsule, ipc == "1", &owners)
        } else {
            Ok(OWNER_EXITED)
        }
    })();
    let cleanup = capsule.mark("guardian.done");
    outcome.and_then(|code| cleanup.map(|()| code))
}

pub(crate) fn all_alive(owners: &[OwnedHandle]) -> io::Result<bool> {
    for owner in owners {
        if !job::parent_alive(owner.as_raw_handle())? {
            return Ok(false);
        }
    }
    Ok(true)
}
