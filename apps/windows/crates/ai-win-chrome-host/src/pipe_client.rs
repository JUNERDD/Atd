use ai_win_chrome_host::{
    browser_stdio::{BrowserStdio, ClientOpener},
    framing::{self, FROM_CHROME, TO_CHROME},
    hello::{self, HostHello},
    identity::{self, HeldProcess, VerifiedBrowserExt},
    pipe::{self, Pipe},
    pipe_connect, relay,
};
use serde_json::json;
use std::{
    io,
    sync::{Arc, atomic::AtomicBool},
    time::Duration,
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
    let parent = checked(
        host.parent(&sid),
        77,
        "could not verify a live parent browser",
    );
    let publisher = checked(
        parent.verified_browser(),
        77,
        "Native Messaging requires a verified browser direct launch. A cmd.exe intermediary is unsupported.",
    );
    let browser = checked(
        BrowserStdio::inherit(&parent, publisher.vendor),
        77,
        "browser stdin and stdout are not distinct client pipes owned by the verified parent",
    );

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
        let message = "The verified browser certificate changed. In Atd, go to Settings → Computer use → Atd for Chrome and choose Refresh to review it.";
        if browser.verify(&parent, publisher.vendor).is_ok() {
            relay::notify_browser(
                browser.output,
                json!({
                    "v":1,"t":"error","code":"browserMismatch","message":message
                }),
            );
        }
        crate::exit(77, message);
    }
    if body != Some(json!({"v":1, "t":"host.ready"})) {
        crate::exit(77, "Atd did not authenticate the native host");
    }
    let openers = checked(
        server
            .ensure_live()
            .and_then(|()| browser.verify(&parent, publisher.vendor)),
        77,
        "could not revalidate the Atd listener and inherited browser pipes",
    );
    for (endpoint, evidence) in ["stdin", "stdout"].into_iter().zip(openers) {
        if let ClientOpener::ChromiumNamePair(code) = evidence {
            eprintln!(
                "Native Messaging {endpoint}: verified the Chromium pipe pair (client opener query unavailable, Windows {code})"
            );
        }
    }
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
    let BrowserStdio { input, output } = browser;
    let result = relay::run(
        (input, Pipe::new(writer, stop.clone()), FROM_CHROME),
        (pipe, output, TO_CHROME),
        stop,
        || server.has_exited() || parent.has_exited(),
    );
    std::hint::black_box((&server, &parent, &host));
    end(result)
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
        Err(io::ErrorKind::TimedOut) => {
            crate::exit(74, "Native Messaging frame made no I/O progress")
        }
        Err(_) => crate::exit(74, "Native Messaging transport failed"),
    }
}
