#[cfg(windows)]
mod acl;
#[cfg(windows)]
mod acl_lock;
#[cfg(windows)]
mod acl_object;
#[cfg(windows)]
mod appcontainer;
#[cfg(windows)]
mod broker;
#[cfg(windows)]
mod broker_identity;
#[cfg(any(windows, test))]
mod broker_request;
#[cfg(windows)]
mod broker_wire;
#[cfg(windows)]
mod capsule;
#[cfg(windows)]
mod ipc;
#[cfg(windows)]
mod ipc_auth;
#[cfg(windows)]
mod job;
#[cfg(windows)]
mod launch;
#[cfg(windows)]
mod launch_worker;
#[cfg(windows)]
mod native;
#[cfg(windows)]
mod ocr;
#[cfg(windows)]
mod pipe;
#[cfg(any(windows, test))]
mod policy;
#[cfg(windows)]
mod process;
#[cfg(windows)]
mod runtime_paths;
#[cfg(windows)]
mod spool;
#[cfg(windows)]
mod stdio;
#[cfg(windows)]
mod storage;
#[cfg(windows)]
mod token_diagnostic;

#[cfg(windows)]
fn dispatch() -> Result<u32, Box<dyn std::error::Error>> {
    use std::{env, path::Path};

    let args = env::args_os().skip(1).collect::<Vec<_>>();
    let (command, params) = args.split_first().ok_or("a helper command is required")?;
    match (command.to_str(), params) {
        (Some("token-diagnostic"), params) => token_diagnostic::run(params),
        (Some("runtime-prepare-data"), [directory]) => {
            runtime_paths::prepare_data(Path::new(directory))?;
            Ok(0)
        }
        (Some("process-created"), [pid]) => {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::System::Threading::PROCESS_SYNCHRONIZE;
            let process = native::open_process(
                pid.to_str().ok_or("invalid process ID")?.parse()?,
                PROCESS_SYNCHRONIZE,
            )?;
            if !job::parent_alive(process.as_raw_handle())? {
                return Err("service process has exited".into());
            }
            println!("{}", native::creation_time(process.as_raw_handle())?);
            Ok(0)
        }
        (Some("pdf-pages"), params) => {
            ocr::render_pages(params)?;
            Ok(0)
        }
        (Some("pdf-count"), [input]) => {
            ocr::page_count(input)?;
            Ok(0)
        }
        (Some("pdf-ocr"), params) => {
            ocr::run(params)?;
            Ok(0)
        }
        (Some("image-jpeg"), params) => {
            ocr::image_jpeg(params)?;
            Ok(0)
        }
        (Some("ocr-status"), []) => {
            ocr::status()?;
            Ok(0)
        }
        (Some("image-ocr"), params) => {
            ocr::image_ocr(params)?;
            Ok(0)
        }
        (Some(command_name), params) if command_name.starts_with("storage-") => {
            storage::run(command, params)?;
            Ok(0)
        }
        (Some("capsule-prepare"), [id]) => {
            capsule::lifecycle::prepare(id)?;
            Ok(0)
        }
        (Some("capsule-release"), [id]) => {
            capsule::lifecycle::release(id)?;
            Ok(0)
        }
        (Some("capsule-recover"), []) => {
            capsule::lifecycle::recover()?;
            Ok(0)
        }
        (Some("spool-reclaim"), [id, stream, from, through]) => {
            spool::reclaim(id, stream, from, through)?;
            Ok(0)
        }
        (Some("broker"), [pid_flag, pid, time_flag, created, pipe_flag, name])
            if pid_flag == "--service-pid"
                && time_flag == "--service-created"
                && pipe_flag == "--pipe" =>
        {
            broker::run(pid, created, name)?;
            Ok(0)
        }
        (Some("run"), [flag, path, options @ ..])
            if flag == "--policy"
                && (options.is_empty() || (options.len() == 1 && options[0] == "--ipc")) =>
        {
            Ok(launch::supervise(Path::new(path), !options.is_empty())?)
        }
        (Some("run-guarded"), [id, ipc, owners @ ..]) => Ok(launch::run_guarded(id, ipc, owners)?),
        _ => Err("invalid helper command".into()),
    }
}

#[cfg(windows)]
fn main() {
    use windows_sys::Win32::System::Threading::ExitProcess;

    let code = match dispatch() {
        Ok(code) => code,
        Err(error) => {
            eprintln!("atd-sandbox-helper: {error}");
            70
        }
    };
    // SAFETY: dispatch completed and dropped every process, job and ACL guard.
    unsafe { ExitProcess(code) };
}

#[cfg(not(windows))]
fn main() {
    eprintln!("atd-sandbox-helper requires Windows");
    std::process::exit(69);
}
