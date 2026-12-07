use super::{Fixture, payload, replace_text};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicIsize, AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Controls::EM_REPLACESEL,
        WindowsAndMessaging::{
            CallWindowProcW, DispatchMessageW, GWLP_WNDPROC, GetWindowThreadProcessId, MSG,
            PM_REMOVE, PeekMessageW, SetWindowLongPtrW, WM_PASTE, WNDPROC,
        },
    },
};

const CHILD: &str = "ATD_EDIT_DELAYED_TARGET_FIXTURE";
const READY: &str = "atd-edit-fixture-ready=";
const OLD: &str = "previous clipboard sample";
const NEW: &str = "concurrent clipboard sample";
const INSERTED: &str = "frozen 😀 delivery";
static ORIGINAL: AtomicIsize = AtomicIsize::new(0);
static REPLACEMENTS: AtomicUsize = AtomicUsize::new(0);
static PASTES: AtomicUsize = AtomicUsize::new(0);

struct Process(Child);

impl Drop for Process {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

#[test]
#[ignore = "requires a native Windows window station and a synthetic child process"]
fn native_edit_fixture_delayed_dispatch_uses_only_its_frozen_payload() {
    if std::env::var_os(CHILD).is_some() {
        delayed_target();
        return;
    }
    let (_, module) = module_path!().split_once("::").unwrap();
    let exact =
        format!("{module}::native_edit_fixture_delayed_dispatch_uses_only_its_frozen_payload");
    let mut child = Process(
        Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", &exact, "--nocapture"])
            .env(CHILD, "1")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let output = child.0.stdout.take().unwrap();
    let (send, receive) = mpsc::sync_channel(1);
    let reader = thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Some((_, handle)) = line.split_once(READY) {
                let _ = send.send(handle.trim().parse::<usize>().unwrap());
            }
        }
    });
    let hwnd = HWND(receive.recv_timeout(Duration::from_secs(4)).unwrap() as *mut _);
    let mut process = 0;
    // SAFETY: Check that the private synthetic HWND belongs to the child before sending.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut process)) };
    assert_eq!(process, child.0.id());
    let mut frozen = payload(INSERTED);
    assert!(
        !replace_text(hwnd, &frozen, 160),
        "the child delays acknowledgement"
    );
    frozen.fill(0);
    drop(frozen);

    let deadline = Instant::now() + Duration::from_secs(4);
    let status = loop {
        if let Some(status) = child.0.try_wait().unwrap() {
            break status;
        }
        assert!(
            Instant::now() < deadline,
            "the synthetic Edit did not finish"
        );
        thread::sleep(Duration::from_millis(10));
    };
    reader.join().unwrap();
    assert!(status.success());
}

fn delayed_target() {
    let edit = Fixture::open(true);
    edit.select(1, 2);
    // SAFETY: The child installs the procedure only in the private Edit it owns on this thread.
    let original =
        unsafe { SetWindowLongPtrW(edit.0, GWLP_WNDPROC, slow_edit as *const () as isize) };
    assert_ne!(original, 0);
    ORIGINAL.store(original, Ordering::Release);
    println!("{READY}{}", edit.0.0 as usize);
    std::io::stdout().flush().unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut message = MSG::default();
    while REPLACEMENTS.load(Ordering::Acquire) == 0 && Instant::now() < deadline {
        // SAFETY: Only the synthetic child window and this thread's valid message buffer are used.
        unsafe {
            if PeekMessageW(&mut message, Some(edit.0), 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&message);
            }
        }
        thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(REPLACEMENTS.load(Ordering::Acquire), 1);
    assert_eq!(PASTES.load(Ordering::Acquire), 0);
    let text = edit.text();
    assert_eq!(text, format!("A{INSERTED}Z"));
    assert!(!text.contains(OLD) && !text.contains(NEW));
}

unsafe extern "system" fn slow_edit(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == WM_PASTE {
        PASTES.fetch_add(1, Ordering::AcqRel);
        // Avoid accessing even the runner's real system clipboard.
        return LRESULT(0);
    }
    if message == EM_REPLACESEL {
        thread::sleep(Duration::from_millis(450));
    }
    // SAFETY: Use the window manager's original procedure value for this same child-owned Edit.
    let original: WNDPROC = unsafe { std::mem::transmute(ORIGINAL.load(Ordering::Acquire)) };
    // SAFETY: Forward the system's original message and marshalled parameters unchanged.
    let result = unsafe { CallWindowProcW(original, hwnd, message, wparam, lparam) };
    if message == EM_REPLACESEL {
        REPLACEMENTS.fetch_add(1, Ordering::AcqRel);
    }
    result
}
