#![cfg(windows)]

use std::{
    env, fs, io,
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    ptr, thread,
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{FILETIME, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom},
    System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        },
        Threading::{GetProcessTimes, OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
    },
};

const HELPER: &str = env!("CARGO_BIN_EXE_atd-sandbox-helper");
const FIXTURE: &str = "ATD_TEST_SANDBOX_BROKER_SHELL";
const BROKER: &str = "ATD_WINDOWS_SANDBOX_BROKER";

#[test]
fn sibling_broker_roundtrip_and_service_job_cleanup() {
    runtime_products();
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path();
    let shell = root.join("Atd.exe");
    fs::copy(env::current_exe().unwrap(), &shell).unwrap();
    fs::copy(HELPER, root.join("atd-sandbox-helper.exe")).unwrap();
    let node = node_candidate();
    let install_node = root.join("resources/node");
    let code = root.join("code");
    fs::create_dir_all(&install_node).unwrap();
    fs::create_dir(&code).unwrap();
    fs::create_dir(root.join("local")).unwrap();
    fs::copy(node, install_node.join("node.exe")).unwrap();
    fs::write(
        root.join("service.cjs"),
        include_str!("windows_jobs_service.cjs"),
    )
    .unwrap();
    fs::write(
        code.join("worker.cjs"),
        include_str!("windows_jobs_worker.cjs"),
    )
    .unwrap();
    let log = fs::File::create(root.join("shell.log")).unwrap();
    let mut shell = Owner(
        Command::new(shell)
            .args([
                "--exact",
                "broker_shell_fixture_process",
                "--ignored",
                "--nocapture",
            ])
            .env(FIXTURE, root)
            .stdin(Stdio::null())
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .unwrap(),
    );
    wait_until(
        Duration::from_secs(140),
        || shell.0.try_wait().unwrap().is_some(),
        root,
    );
    assert!(shell.0.wait().unwrap().success(), "{}", logs(root));
    assert!(root.join("test-passed").is_file(), "{}", logs(root));
    drop(shell);
    scratch.close().unwrap();
}

#[test]
#[ignore = "invoked as the isolated shell by sibling_broker_roundtrip_and_service_job_cleanup"]
fn broker_shell_fixture_process() {
    let root =
        PathBuf::from(env::var_os(FIXTURE).expect("start via the sandbox broker integration"));

    let products = runtime_products();
    let name = format!(r"\\.\pipe\atd-sandbox-broker-{}", random_id());
    let outer = service_job();
    let local = root.join("local");
    let node = root.join("resources/node/node.exe");
    let service_log = fs::File::create(root.join("service.log")).unwrap();
    let mut service = Owner(
        Command::new(node)
            .arg(root.join("service.cjs"))
            .arg(&root)
            .args(products)
            .env("LOCALAPPDATA", &local)
            .env(BROKER, &name)
            .stdin(Stdio::null())
            .stdout(service_log.try_clone().unwrap())
            .stderr(service_log)
            .spawn()
            .unwrap(),
    );
    // SAFETY: Assign the fixture's still-gated Node process to an ordinary no-breakaway Job.
    let assigned =
        unsafe { AssignProcessToJobObject(outer.as_raw_handle(), service.0.as_raw_handle()) };
    assert_ne!(
        assigned,
        0,
        "external Job prevented fixture setup: {}",
        io::Error::last_os_error()
    );

    let log = fs::File::create(root.join("broker.log")).unwrap();
    let mut broker = Owner(
        Command::new(root.join("atd-sandbox-helper.exe"))
            .arg("broker")
            .arg("--service-pid")
            .arg(service.0.id().to_string())
            .arg("--service-created")
            .arg(created(&service.0).to_string())
            .arg("--pipe")
            .arg(name)
            .env("LOCALAPPDATA", &local)
            .env_remove(BROKER)
            .stdin(Stdio::null())
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .unwrap(),
    );
    fs::write(root.join("run-service"), []).unwrap();

    let mut live = None;
    wait_until(
        Duration::from_secs(115),
        || {
            assert!(broker.0.try_wait().unwrap().is_none(), "{}", logs(&root));
            assert!(service.0.try_wait().unwrap().is_none(), "{}", logs(&root));
            live = live_worker(&root);
            live.is_some()
        },
        &root,
    );
    let (worker, guardian, capsule) = live.unwrap();
    let worker = running_process(worker, &root);
    let guardian = running_process(guardian, &root);
    let owner = format!("owner-{}-{}", service.0.id(), created(&service.0));
    // Shell shutdown closes the only outer Job handle, removing Node and the in-Job wrapper.
    drop(outer);
    exited(service.0.as_raw_handle(), &root);
    exited(worker.as_raw_handle(), &root);
    exited(guardian.as_raw_handle(), &root);
    exited(broker.0.as_raw_handle(), &root);
    assert!(broker.0.wait().unwrap().success(), "{}", logs(&root));
    let owner = local.join("atd-sandbox-launches-v1").join(owner);
    assert!(!owner.join(capsule).exists(), "{}", logs(&root));
    let pending = owner.join(fs::read_to_string(root.join("unstarted-capsule")).unwrap());
    assert!(pending.join("ipc.key").is_file(), "{}", logs(&root));
    let recovery = Command::new(root.join("atd-sandbox-helper.exe"))
        .arg("capsule-recover")
        .env("LOCALAPPDATA", &local)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(recovery.success() && !owner.exists(), "{}", logs(&root));
    let recovery = local.join("atd-sandbox-recovery-v1");
    assert!(
        fs::read_dir(recovery).unwrap().next().is_none(),
        "{}",
        logs(&root)
    );
    fs::rename(root.join("data-abrupt"), root.join("data-cleaned")).unwrap();
    assert!(!root.join("escaped").exists());
    fs::write(root.join("test-passed"), []).unwrap();
}

fn runtime_products() -> [PathBuf; 2] {
    let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..");
    [
        "packages/app-kit/dist/node/index.js",
        "apps/agent-service/dist/plugins/runtime/process.js",
    ]
    .map(|relative| {
        let entry = workspace.join(relative);
        assert!(
            entry.is_file(),
            "Missing {}. Run pnpm --filter @atd/agent-service... build and pnpm --filter @atd/app-kit build from the workspace root before running this fixture.",
            entry.display()
        );
        fs::canonicalize(entry).unwrap()
    })
}

fn live_worker(root: &Path) -> Option<(u32, u32, String)> {
    let record = fs::read_to_string(root.join("live-worker")).ok()?;
    let mut fields = record.lines();
    let worker = fields.next()?.parse().ok()?;
    let guardian = fields.next()?.parse().ok()?;
    let capsule = fields.next()?;
    let nonce = capsule.strip_prefix("launch-")?;
    (worker != 0
        && guardian != 0
        && worker != guardian
        && nonce.len() == 32
        && nonce
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        && fields.next().is_none())
    .then(|| (worker, guardian, capsule.to_owned()))
}

fn running_process(pid: u32, root: &Path) -> OwnedHandle {
    // SAFETY: The fixture published this PID while it and its guardian were still active.
    let process = owned(unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) });
    // SAFETY: OpenProcess supplied an owned, waitable process handle.
    let status = unsafe { WaitForSingleObject(process.as_raw_handle(), 0) };
    assert_eq!(status, WAIT_TIMEOUT, "{}", logs(root));
    process
}

fn service_job() -> OwnedHandle {
    // SAFETY: NULL arguments create an anonymous non-inheritable Job.
    let job = owned(unsafe { CreateJobObjectW(ptr::null(), ptr::null()) });
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: Job and limits are valid and the structure matches its information class.
    let ok = unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            ptr::from_ref(&limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    assert_ne!(ok, 0, "{}", io::Error::last_os_error());
    job
}

fn created(child: &Child) -> u64 {
    let mut created = FILETIME::default();
    let mut exited = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    // SAFETY: The service handle is retained and the four output slots are distinct.
    let ok = unsafe {
        GetProcessTimes(
            child.as_raw_handle(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    };
    assert_ne!(ok, 0, "{}", io::Error::last_os_error());
    (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime)
}

fn exited(process: HANDLE, root: &Path) {
    // SAFETY: The caller retains the exact process handle, open with SYNCHRONIZE.
    let result = unsafe { WaitForSingleObject(process, 10_000) };
    assert_eq!(result, WAIT_OBJECT_0, "{}", logs(root));
}

fn random_id() -> String {
    let mut random = [0; 16];
    // SAFETY: The system RNG writes only to the specified live buffer.
    let result = unsafe {
        BCryptGenRandom(
            ptr::null_mut(),
            random.as_mut_ptr(),
            16,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    assert!(result >= 0);
    use std::fmt::Write as _;
    random
        .iter()
        .fold(String::with_capacity(32), |mut output, byte| {
            write!(output, "{byte:02x}").unwrap();
            output
        })
}

fn node_candidate() -> PathBuf {
    let path = env::var_os("ATD_SMOKE_NODE_EXE")
        .map(PathBuf::from)
        .or_else(|| {
            let path = env::var_os("PATH")?;
            env::split_paths(&path)
                .map(|dir| dir.join("node.exe"))
                .find(|file| file.is_absolute() && file.is_file())
        })
        .expect("use native Node from PATH or set ATD_SMOKE_NODE_EXE");
    assert!(
        path.is_absolute() && path.is_file(),
        "invalid Node fixture at {}",
        path.display()
    );
    path
}

fn wait_until(timeout: Duration, mut condition: impl FnMut() -> bool, root: &Path) {
    let deadline = Instant::now() + timeout;
    while !condition() {
        assert!(
            Instant::now() < deadline,
            "Windows sandbox fixture timed out:\n{}",
            logs(root)
        );
        thread::sleep(Duration::from_millis(25));
    }
}

fn logs(root: &Path) -> String {
    let mut result = String::new();
    use std::fmt::Write as _;
    for name in ["shell.log", "service.log", "broker.log"] {
        let read = fs::read_to_string(root.join(name)).unwrap_or_default();
        writeln!(result, "{name}: {read}").unwrap();
    }
    result
}

fn owned(handle: HANDLE) -> OwnedHandle {
    assert!(!handle.is_null(), "{}", io::Error::last_os_error());
    // SAFETY: Only used for non-NULL newly opened kernel handles.
    unsafe { OwnedHandle::from_raw_handle(handle) }
}

struct Owner(Child);

impl Drop for Owner {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
