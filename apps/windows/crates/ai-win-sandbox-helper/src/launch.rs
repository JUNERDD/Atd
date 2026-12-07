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
    capsule::{Capsule, lifecycle},
    job, launch_worker,
    native::{inherit, owned, parent_with_access, same_process, stage},
    policy::{Mode, invalid},
    process::{self, Child, Startup},
    stdio::Stdio,
};

pub(crate) const OWNER_EXITED: u32 = 125;
pub(crate) const WATCH_RIGHTS: u32 = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;

pub(crate) fn supervise(path: &Path, ipc: bool) -> io::Result<u32> {
    let service = stage(
        "identify service process",
        parent_with_access(PROCESS_SYNCHRONIZE),
    )?;
    let owner = service.as_raw_handle();
    let capsule = stage(
        "open private sandbox launch capsule",
        Capsule::from_path(path, owner),
    )?;
    let outcome = supervise_capsule(&capsule, &service, ipc);
    let id = capsule.id.clone();
    drop(capsule);
    // If a guardian was started, it releases the worker and owns cleanup. Before that handoff,
    // a terminating service still leaves the wrapper responsible for the capsule.
    if outcome.is_err() && !job::parent_alive(owner)? {
        stage(
            "reclaim abandoned sandbox capsule",
            lifecycle::reap(&id, owner),
        )?;
    }
    outcome
}

fn supervise_capsule(capsule: &Capsule, service: &OwnedHandle, ipc: bool) -> io::Result<u32> {
    let guardian = if let Some(name) = std::env::var_os(broker::ENV) {
        broker::request(name.as_os_str(), capsule, ipc, service)?
    } else {
        if capsule.policy()?.mode == Mode::Appcontainer {
            job::require_independent()?;
        }
        // SAFETY: GetCurrentProcess returns the calling process pseudohandle.
        let wrapper = unsafe { GetCurrentProcess() };
        start_guardian(capsule, ipc, service.as_raw_handle(), wrapper, None)?.process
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
    let helper = std::env::current_exe()?;
    let cwd = helper
        .parent()
        .ok_or_else(|| invalid("Windows sandbox helper has no executable directory"))?;
    let mut command = vec![
        helper.as_os_str().into(),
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
                cwd: Some(cwd),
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
    let owner = owners[0].as_raw_handle();
    let id = id.to_str().ok_or_else(|| invalid("invalid launch ID"))?;
    let capsule = Capsule::open(id, owner)?;
    capsule.verify_started()?;
    let outcome = (|| {
        if !all_alive(&owners)? {
            return Ok(OWNER_EXITED);
        }
        let parent = parent_with_access(PROCESS_SYNCHRONIZE)?;
        if !same_process(
            parent.as_raw_handle(),
            owners.last().expect("verified owner list").as_raw_handle(),
        ) {
            return Err(invalid(
                "sandbox guardian did not inherit its actual parent",
            ));
        }
        launch_worker::run(&capsule, ipc == "1", &owners)
    })();
    let completed = if job::parent_alive(owner)? {
        capsule.mark("guardian.done")
    } else {
        Ok(())
    };
    // If the wrapper exited before the guardian finished, Node may have closed its
    // readers already. Either side may finish second and reclaim the capsule.
    drop(capsule);
    let cleanup = stage(
        "reclaim released sandbox capsule",
        lifecycle::reap(id, owner),
    );
    let cleanup = completed.and(cleanup);
    match (outcome, cleanup) {
        (Ok(code), Ok(())) => Ok(code),
        (Ok(_), Err(error)) | (Err(error), Ok(())) => Err(error),
        (Err(error), Err(cleanup)) => Err(io::Error::other(format!("{error}; {cleanup}"))),
    }
}

pub(crate) fn all_alive(owners: &[OwnedHandle]) -> io::Result<bool> {
    for owner in owners {
        if !job::parent_alive(owner.as_raw_handle())? {
            return Ok(false);
        }
    }
    Ok(true)
}
