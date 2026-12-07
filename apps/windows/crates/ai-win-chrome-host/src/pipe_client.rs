use ai_win_chrome_host::{
    framing::{self, FROM_CHROME, TO_CHROME},
    hello::{self, HostHello},
    identity::{self, HeldProcess},
    pipe::{self, Pipe},
    pipe_connect,
};
use serde_json::json;
use std::{
    fs::File,
    io::{self, Read, Write},
    sync::{Arc, atomic::AtomicBool},
    time::Duration,
};
use windows::Win32::{
    Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle, HANDLE},
    System::{
        Console::{GetStdHandle, STD_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
        Threading::GetCurrentProcess,
    },
};

pub fn run(origin: &str) -> ! {
    let sid = checked(
        identity::current_sid(),
        78,
        "could not determine the Windows user SID",
    );
    let file = match pipe_connect::connect(&pipe::name(&sid)) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => crate::exit(69, "Atd is not listening"),
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
            crate::exit(77, "the Atd pipe does not admit this user")
        }
        Err(_) => crate::exit(74, "could not connect to the Atd pipe"),
    };
    if origin != hello::origin() {
        crate::exit(77, "the caller origin is not registered for this build");
    }
    let peer_pid = checked(
        pipe::peer_pid(&file, true),
        77,
        "could not identify the Atd listener",
    );
    let server = checked(
        HeldProcess::open(peer_pid, &sid),
        77,
        "could not verify the Atd listener",
    );
    let own_pid = std::process::id();
    let host = checked(
        HeldProcess::open(own_pid, &sid),
        77,
        "could not verify the Native Messaging host process",
    );
    let sibling = host.path.with_file_name(hello::SHELL_EXE);
    checked(
        identity::verify_atd(&server, &sibling),
        77,
        "the listener is not this installation's Atd",
    );
    let parent = host.parent(&sid).unwrap_or_else(|_| {
        reject_browser(
            "browserNotVerified",
            "Native Messaging could not verify a live parent browser.",
        )
    });
    if identity::verified_browser(&parent.file, &parent.path).is_err() {
        reject_browser(
            "browserNotVerified",
            "Native Messaging requires a verified browser direct launch. A cmd.exe intermediary is unsupported.",
        );
    }

    let stop = Arc::new(AtomicBool::new(false));
    let writer = checked(file.try_clone(), 74, "could not duplicate the Atd pipe");
    let mut pipe = Pipe::new(file, stop.clone());
    pipe.set_deadline(Some(Duration::from_secs(8)));
    let body = checked(
        framing::read(&mut pipe, 1024),
        77,
        "Atd did not authenticate the native host",
    )
    .and_then(|body| framing::decode(&body).ok());
    if body == Some(json!({"v":1,"t":"host.refused","reason":"publisherChanged"})) {
        reject_browser(
            "browserMismatch",
            "The verified browser certificate changed. In Atd, go to Settings → Computer use → Atd for Chrome and choose Refresh to review it.",
        );
    }
    if body != Some(json!({"v":1, "t":"host.ready"})) {
        crate::exit(77, "Atd did not authenticate the native host");
    }
    checked(
        server.ensure_live().and_then(|()| parent.ensure_live()),
        77,
        "the browser or Atd exited",
    );
    let msg = HostHello {
        v: 1,
        t: "host.hello".into(),
        origin: origin.into(),
        pid: own_pid,
        ppid: parent.pid,
        browser_path: parent.path.to_string_lossy().into_owned(),
    };
    checked(
        framing::write(
            &mut pipe,
            &serde_json::to_vec(&msg).expect("serialize K2 host hello"),
            16_384,
        ),
        74,
        "could not send host.hello",
    );
    pipe.set_deadline(None);
    let input = checked(stdio(STD_INPUT_HANDLE), 74, "could not open browser input");
    let output = checked(
        stdio(STD_OUTPUT_HANDLE),
        74,
        "could not open browser output",
    );

    // Each pump owns its pipe handle. Process exit cancels the other pump's outstanding read.
    // Keep the verified file/process handles alive until one leg closes.
    std::thread::spawn(move || end(pump(pipe, output, TO_CHROME)));
    let result = pump(input, Pipe::new(writer, stop), FROM_CHROME);
    std::hint::black_box((&server, &parent, &host));
    end(result)
}

fn pump(mut input: impl Read, mut output: impl Write, limit: usize) -> io::Result<()> {
    while let Some(body) = framing::read(&mut input, limit)? {
        framing::write(&mut output, &body, limit)?;
    }
    Ok(())
}

fn stdio(which: STD_HANDLE) -> io::Result<File> {
    // SAFETY: The Win32 standard handle is borrowed. DuplicateHandle gives File exclusive
    // ownership of a copy. File uses the native handle directly without C runtime translation.
    unsafe {
        let process = GetCurrentProcess();
        let mut duplicate = HANDLE::default();
        let raw = GetStdHandle(which).map_err(identity::io_error)?;
        DuplicateHandle(
            process,
            raw,
            process,
            &mut duplicate,
            0,
            false,
            DUPLICATE_SAME_ACCESS,
        )
        .map_err(identity::io_error)?;
        Ok(File::from(identity::own(duplicate)?))
    }
}

fn checked<T>(result: io::Result<T>, code: i32, message: &str) -> T {
    result.unwrap_or_else(|_| crate::exit(code, message))
}

fn end(result: io::Result<()>) -> ! {
    match result.map_err(|e| e.kind()) {
        Ok(()) | Err(io::ErrorKind::BrokenPipe | io::ErrorKind::ConnectionReset) => {
            crate::exit(0, "")
        }
        Err(io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof) => {
            crate::exit(65, "invalid K2 frame")
        }
        Err(_) => crate::exit(74, "Native Messaging transport failed"),
    }
}

fn reject_browser(code: &str, message: &str) -> ! {
    if let Ok(mut output) = stdio(STD_OUTPUT_HANDLE) {
        let _ = framing::send(
            &mut output,
            &json!({"v":1,"t":"error",
            "code":code,"message":message}),
            "browser",
        );
    }
    crate::exit(77, message)
}
