use std::{
    ffi::c_void,
    io,
    mem::size_of,
    os::windows::io::{AsRawHandle, OwnedHandle},
    ptr, thread,
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{HANDLE, WAIT_ABANDONED_0, WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::{
        JobObjects::{
            CreateJobObjectW, IsProcessInJob, JOB_OBJECT_CPU_RATE_CONTROL_ENABLE,
            JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_BASIC_UI_RESTRICTIONS,
            JOBOBJECT_CPU_RATE_CONTROL_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOBOBJECTINFOCLASS, JobObjectBasicAccountingInformation, JobObjectBasicUIRestrictions,
            JobObjectCpuRateControlInformation, JobObjectExtendedLimitInformation,
            QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
        },
        SystemServices::JOB_OBJECT_UILIMIT_ALL,
        Threading::{
            BELOW_NORMAL_PRIORITY_CLASS, GetCurrentProcess, INFINITE, PROCESS_CREATION_FLAGS,
            PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            PROCESS_POWER_THROTTLING_STATE, ProcessPowerThrottling, SetProcessInformation,
            WaitForMultipleObjects, WaitForSingleObject,
        },
    },
};

use crate::{
    native::{check, owned},
    policy::{Mode, Policy},
};

fn set_job<T>(job: &OwnedHandle, kind: JOBOBJECTINFOCLASS, value: &T) -> io::Result<()> {
    // SAFETY: job is valid; each call pairs an information class with its documented repr(C) type.
    check(unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            kind,
            ptr::from_ref(value).cast(),
            size_of::<T>() as u32,
        )
    })
}

pub(crate) fn create(policy: &Policy) -> io::Result<OwnedHandle> {
    // SAFETY: With NULL arguments this creates an anonymous, noninheritable job object.
    let job = owned(unsafe { CreateJobObjectW(ptr::null(), ptr::null()) })?;
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if policy.max_processes > 0 {
        limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        limits.BasicLimitInformation.ActiveProcessLimit = policy.max_processes;
    }
    if policy.mode == Mode::Appcontainer {
        limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        limits.ProcessMemoryLimit = 4 * 1024 * 1024 * 1024;
        set_job(
            &job,
            JobObjectBasicUIRestrictions,
            &JOBOBJECT_BASIC_UI_RESTRICTIONS {
                UIRestrictionsClass: JOB_OBJECT_UILIMIT_ALL,
            },
        )?;
        let mut cpu = JOBOBJECT_CPU_RATE_CONTROL_INFORMATION {
            ControlFlags: JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP,
            ..Default::default()
        };
        cpu.Anonymous.CpuRate = 8_000;
        set_job(&job, JobObjectCpuRateControlInformation, &cpu)?;
    }
    set_job(&job, JobObjectExtendedLimitInformation, &limits)?;
    Ok(job)
}

pub(crate) fn flags(policy: &Policy) -> PROCESS_CREATION_FLAGS {
    if policy.low_priority {
        BELOW_NORMAL_PRIORITY_CLASS
    } else {
        0
    }
}

pub(crate) fn require_independent() -> io::Result<()> {
    let mut inside = 0;
    // SAFETY: The process pseudohandle is valid; NULL queries membership in any job.
    check(unsafe { IsProcessInJob(GetCurrentProcess(), ptr::null_mut(), &mut inside) })?;
    if inside != 0 {
        return Err(io::Error::other(
            "Windows AppContainer needs an independent sandbox guardian; an external Job owns this process",
        ));
    }
    Ok(())
}

pub(crate) fn eco_qos(process: HANDLE) {
    let eco = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
    };
    // SAFETY: process is valid and the buffer matches ProcessPowerThrottling. Older kernels can
    // refuse this optional hint; BELOW_NORMAL_PRIORITY_CLASS is already active on the child.
    unsafe {
        SetProcessInformation(
            process,
            ProcessPowerThrottling,
            ptr::from_ref(&eco).cast::<c_void>(),
            size_of_val(&eco) as u32,
        )
    };
}

pub(crate) fn wait(process: HANDLE, cancel: &[HANDLE]) -> io::Result<bool> {
    let mut handles = vec![process];
    handles.extend_from_slice(cancel);
    // SAFETY: All handles live through the call and are open with SYNCHRONIZE.
    match unsafe { WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, INFINITE) } {
        WAIT_OBJECT_0 => Ok(true),
        result if result > WAIT_OBJECT_0 && result < WAIT_OBJECT_0 + handles.len() as u32 => {
            Ok(false)
        }
        _ => Err(io::Error::last_os_error()),
    }
}

pub(crate) fn parent_alive(parent: HANDLE) -> io::Result<bool> {
    // SAFETY: parent is a process handle open with SYNCHRONIZE.
    match unsafe { WaitForSingleObject(parent, 0) } {
        WAIT_TIMEOUT => Ok(true),
        WAIT_OBJECT_0 => Ok(false),
        _ => Err(io::Error::last_os_error()),
    }
}

pub(crate) fn terminate_and_wait(job: &OwnedHandle, process: HANDLE, code: u32) -> io::Result<()> {
    // SAFETY: The helper owns this job, which contains the target and (trusted mode) its children.
    check(unsafe { TerminateJobObject(job.as_raw_handle(), code) })?;
    const MILLIS: u32 = 5_000;
    let deadline = Instant::now() + Duration::from_millis(u64::from(MILLIS));
    let timeout = || io::Error::new(io::ErrorKind::TimedOut, "sandbox Job termination timed out");
    // SAFETY: The handle is valid and process termination signals it.
    match unsafe { WaitForSingleObject(process, MILLIS) } {
        WAIT_OBJECT_0 => {}
        WAIT_TIMEOUT => return Err(timeout()),
        WAIT_FAILED | WAIT_ABANDONED_0 => return Err(io::Error::last_os_error()),
        _ => return Err(io::Error::other("unexpected process wait result")),
    }
    loop {
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: The job is retained and the output buffer matches the information class.
        check(unsafe {
            QueryInformationJobObject(
                job.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                ptr::from_mut(&mut accounting).cast(),
                size_of_val(&accounting) as u32,
                ptr::null_mut(),
            )
        })?;
        if accounting.ActiveProcesses == 0 {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(timeout());
        }
        thread::sleep(Duration::from_millis(2));
    }
}
