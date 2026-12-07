pub(crate) mod authorization;
mod dispatch;
mod lifecycle;

use crate::guard::{Revocation, Stop};
use ai_win_driver_kit::*;
use authorization::Shell;
use dispatch::Engine;
use std::{
    io,
    sync::{Arc, Mutex, mpsc},
    thread,
    time::Instant,
};
use windows::Win32::UI::HiDpi::{
    AreDpiAwarenessContextsEqual, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    GetThreadDpiAwarenessContext, SetProcessDpiAwarenessContext,
};

type Work = (DriverRequestFrame, Instant);

pub(crate) fn run() -> io::Result<()> {
    let shell = Shell::authenticate().ok();
    if shell.is_some() {
        configure_dpi()?;
    }
    run_protocol(shell)
}

fn configure_dpi() -> io::Result<()> {
    // SAFETY: This executable owns its DPI context. The call precedes creating any HWNDs.
    unsafe {
        let wanted = DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2;
        if let Err(error) = SetProcessDpiAwarenessContext(wanted)
            && !AreDpiAwarenessContextsEqual(GetThreadDpiAwarenessContext(), wanted).as_bool()
        {
            return Err(io::Error::other(error));
        }
    };
    Ok(())
}

fn run_protocol(shell: Option<Shell>) -> io::Result<()> {
    let generation = std::env::var("AI_COMPUTER_DRIVER_GENERATION")
        .ok()
        .and_then(|value| value.parse().ok())
        .filter(|value| *value != 0)
        .unwrap_or(1);
    let authorized = shell.is_some();
    let cancellation = Revocation::default();
    let (sender, work) = mpsc::sync_channel(1);
    let (ready, receiver) = mpsc::sync_channel(0);
    let active = Arc::new(Mutex::new(None));
    let worker_cancellation = cancellation.clone();
    let worker_active = Arc::clone(&active);
    thread::spawn(move || {
        let mut engine = Engine::new(generation, worker_cancellation, shell);
        if ready.send(engine.hello()).is_err() {
            return;
        }
        for (frame, received) in work {
            let DriverRequestFrame { id, request }: DriverRequestFrame = frame;
            let result = engine.handle(request, received);
            let mut active = worker_active.lock().expect("active request lock");
            if respond(id, result).is_err() {
                break;
            }
            *active = None;
        }
    });

    let hello = receiver.recv().map_err(io::Error::other)?;
    send(DriverOutgoing::Event {
        event: DriverEvent::Ready(hello.clone()),
    })?;
    let result = listen(sender, &active, &hello, &cancellation, authorized);
    cancellation.stop(Stop::Cancelled);
    // A blocked provider call cannot hold the parent-liveness pipeline open. Once main returns
    // Windows tears down any remaining worker thread and hooks.
    result
}

fn listen(
    sender: mpsc::SyncSender<Work>,
    active: &Mutex<Option<i64>>,
    hello: &DriverHello,
    cancellation: &Revocation,
    authorized: bool,
) -> io::Result<()> {
    let mut stdin = io::stdin().lock();
    let mut last_id = 0;
    while let Some(frame) = read_frame::<DriverRequestFrame>(&mut stdin)? {
        if frame.id <= last_id {
            respond(
                frame.id,
                Err(DriverFailure::new(
                    DriverRefusalCode::BadRequest,
                    "Request ids must increase",
                )),
            )?;
            continue;
        }
        last_id = frame.id;
        match &frame.request {
            DriverRequest::Hello(request) => {
                let result = if request.client_protocol_version == PROTOCOL_VERSION {
                    Ok(DriverResult::Hello(hello.clone()))
                } else {
                    Err(DriverFailure::new(
                        DriverRefusalCode::BadRequest,
                        "Driver protocol version mismatch",
                    ))
                };
                respond(frame.id, result)?;
            }
            _ if !authorized => respond(frame.id, Err(Shell::refusal()))?,
            DriverRequest::Cancel(request) => {
                let stopping =
                    *active.lock().expect("active request lock") == Some(request.cancel_id);
                if stopping {
                    cancellation.stop(Stop::Cancelled);
                }
                respond(
                    frame.id,
                    Ok(DriverResult::Cancel(DriverAck { ok: stopping })),
                )?;
            }
            _ => {
                let mut active = active.lock().expect("active request lock");
                if active.is_some() {
                    if matches!(frame.request, DriverRequest::Release(_)) {
                        cancellation.stop(Stop::Cancelled);
                    }
                    respond(
                        frame.id,
                        Err(DriverFailure::new(
                            DriverRefusalCode::Cancelled,
                            "Driver is busy with an outstanding operation",
                        )),
                    )?;
                } else {
                    let id = frame.id;
                    *active = Some(id);
                    sender
                        .send((frame, Instant::now()))
                        .map_err(io::Error::other)?;
                }
            }
        }
    }
    Ok(())
}

fn respond(id: i64, result: Result<DriverResult, DriverFailure>) -> io::Result<()> {
    send(DriverOutgoing::Response {
        response: DriverResponseFrame::new(id, result),
    })
}

fn send(outgoing: DriverOutgoing) -> io::Result<()> {
    write_frame(io::stdout().lock(), &outgoing)
}
