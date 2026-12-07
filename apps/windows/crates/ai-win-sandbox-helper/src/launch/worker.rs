use std::{
    ffi::OsString,
    io::{self, Write},
    os::windows::io::{AsRawHandle, OwnedHandle},
};

use windows_sys::Win32::System::{
    JobObjects::IsProcessInJob,
    Threading::{BELOW_NORMAL_PRIORITY_CLASS, CREATE_SUSPENDED},
};

use crate::{
    acl::Grants,
    appcontainer::{Capability, Container},
    capsule::Capsule,
    ipc::{self, Relay},
    job,
    launch::{OWNER_EXITED, all_alive},
    native::{check, stage},
    policy::{Mode, Policy},
    process::{self, Startup},
    runtime_paths::RuntimeAnchors,
    spool,
    stdio::Stdio,
};

pub(crate) fn run(capsule: &Capsule, wants_ipc: bool, owners: &[OwnedHandle]) -> io::Result<u32> {
    let mut policy = stage("read guarded launch policy", capsule.policy())?;
    if policy.mode == Mode::Appcontainer {
        job::require_independent()?;
    }
    stage(
        "initialize sandbox output spools",
        spool::initialize(capsule, owners[0].as_raw_handle()),
    )?;
    if !all_alive(owners)? {
        return Ok(OWNER_EXITED);
    }
    let runtime = stage(
        "verify Windows runtime paths",
        RuntimeAnchors::prepare(&mut policy),
    )?;
    let mut control = capsule.create("control")?;
    let cancel = owners
        .iter()
        .map(AsRawHandle::as_raw_handle)
        .collect::<Vec<_>>();
    let (relay, worker_ipc) = if wants_ipc {
        let (relay, worker) = stage(
            "open private IPC",
            ipc::accept(&mut control, &capsule.key()?, cancel[0], &cancel),
        )?;
        (Some(relay), Some(worker))
    } else {
        (None, None)
    };
    let stdout = capsule.output("stdout")?;
    let stderr = capsule.output("stderr")?;
    let stdio = Stdio::new(&stdout, &stderr, worker_ipc.as_ref())?;
    drop(worker_ipc);
    let mut container = if policy.mode == Mode::Appcontainer {
        Some(stage("create AppContainer profile", Container::new())?)
    } else {
        None
    };
    let grants = container
        .as_ref()
        .map(|container| {
            stage(
                "grant AppContainer filesystem access",
                Grants::apply(&policy, container.sid(), cancel[1], runtime.as_ref()),
            )
        })
        .transpose();
    let outcome = grants.and_then(|mut grants| {
        let result = runtime.as_ref().map_or(Ok(()), RuntimeAnchors::verify);
        let result = result.and_then(|()| {
            run_child(
                &policy,
                owners,
                stdio,
                relay,
                &mut control,
                container.as_ref(),
                grants.as_ref(),
            )
        });
        finish(
            result,
            stage(
                "release filesystem grants",
                grants.as_mut().map_or(Ok(()), Grants::release),
            ),
        )
    });
    finish(
        outcome,
        stage(
            "release AppContainer profile",
            container.as_mut().map_or(Ok(()), Container::release),
        ),
    )
}

fn finish(outcome: io::Result<u32>, cleanup: io::Result<()>) -> io::Result<u32> {
    match (outcome, cleanup) {
        (Ok(code), Ok(())) => Ok(code),
        (Ok(_), Err(error)) | (Err(error), Ok(())) => Err(error),
        (Err(error), Err(cleanup)) => Err(io::Error::other(format!("{error}; {cleanup}"))),
    }
}

fn run_child(
    policy: &Policy,
    owners: &[OwnedHandle],
    stdio: Stdio,
    relay: Option<Relay>,
    control: &mut impl Write,
    container: Option<&Container>,
    grants: Option<&Grants>,
) -> io::Result<u32> {
    if !all_alive(owners)? {
        return Ok(OWNER_EXITED);
    }
    let job = stage("configure child job", job::create(policy))?;
    let capability = if container.is_some() {
        Capability::new(policy.network)?
    } else {
        None
    };
    let security = container.map(|value| Capability::for_process(value, capability.as_deref()));
    let argv = policy.argv.iter().map(OsString::from).collect::<Vec<_>>();
    let mut env = policy.env.clone();
    if relay.is_some() {
        env.insert("ATD_SANDBOX_IPC_FD".into(), "3".into());
    }
    let flags = job::flags(policy);
    let child = stage(
        "create suspended sandbox target",
        process::create(
            &argv,
            Startup {
                stdio: &stdio,
                cwd: Some(&policy.cwd),
                env: Some(&env),
                job: Some(&job),
                capabilities: security.as_ref(),
                extra_handles: &[],
                flags: flags | CREATE_SUSPENDED,
            },
        ),
    )?;
    // No child-side endpoint remains in the guardian after this drop.
    drop(stdio);
    let worker = child.process.as_raw_handle();
    let prepare = (|| {
        let mut in_job = 0;
        // SAFETY: Both retained handles belong to the suspended target and new isolation job.
        check(unsafe { IsProcessInJob(worker, job.as_raw_handle(), &mut in_job) })?;
        if in_job == 0 {
            return Err(io::Error::other(
                "suspended target was not assigned to its isolation job",
            ));
        }
        if let Some(container) = container {
            stage(
                "verify suspended AppContainer token",
                container.verify_process(worker),
            )?;
            stage(
                "record AppContainer worker",
                container.record_worker(worker),
            )?;
        }
        if let Some(grants) = grants {
            grants.record_worker(worker)?;
        }
        if !all_alive(owners)? {
            return Ok(false);
        }
        if flags & BELOW_NORMAL_PRIORITY_CLASS != 0 {
            job::eco_qos(worker);
        }
        writeln!(control, "ATD_SANDBOX_CHILD_PID={}", child.pid)?;
        child.resume()?;
        Ok(true)
    })();
    let reap = || {
        stage(
            "reap sandbox job",
            job::terminate_and_wait(&job, worker, OWNER_EXITED),
        )
    };
    let completed = match prepare {
        Ok(true) => {
            if let Some(relay) = relay {
                relay.wait(&child.process, owners, reap)?
            } else {
                let cancel = owners
                    .iter()
                    .map(AsRawHandle::as_raw_handle)
                    .collect::<Vec<_>>();
                let waited = job::wait(worker, &cancel);
                reap()?;
                waited?
            }
        }
        other => {
            // Even if the membership proof failed, terminate this exact suspended process.
            child.terminate();
            reap()?;
            other?
        }
    };
    if completed {
        process::exit_code(&child.process)
    } else {
        Ok(OWNER_EXITED)
    }
}
