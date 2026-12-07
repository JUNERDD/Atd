use serde_json::Value;
use std::{
    fs::File,
    io::{self, Read, Write},
    os::windows::io::AsRawHandle,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows::Win32::{Foundation::HANDLE, System::IO::CancelSynchronousIo};

use super::{frame_progress::FrameProgress, framing};

const CHECK_INTERVAL: Duration = Duration::from_millis(25);
const CANCEL_BUDGET: Duration = Duration::from_millis(420);
const IN_FLIGHT_TIMEOUT: Duration = Duration::from_secs(5);
// A synchronous pipe write may wait for its entire buffer. Submit bounded writes so a slow
// reader that drains the pipe a piece at a time produces actual successful byte counts.
const WRITE_SLICE: usize = 4096;

/// The supervisor retains both authenticated peer identities. Windows only cancels a synchronous
/// operation already issued by that thread, so repeat cancellation during the short drain window
/// and have the process owner exit after the deadline if a kernel driver still has a pump blocked.
pub fn run<R1, W1, R2, W2>(
    first: (R1, W1, usize),
    second: (R2, W2, usize),
    stop: Arc<AtomicBool>,
    peer_exited: impl Fn() -> bool,
) -> io::Result<()>
where
    R1: Read + Send + 'static,
    W1: Write + Send + 'static,
    R2: Read + Send + 'static,
    W2: Write + Send + 'static,
{
    let (done, completed) = mpsc::sync_channel(2);
    let first_progress = Arc::new(FrameProgress::default());
    let second_progress = Arc::new(FrameProgress::default());
    let first = start_pump(first, stop.clone(), first_progress.clone(), done.clone())?;
    let second = match start_pump(second, stop.clone(), second_progress.clone(), done) {
        Ok(worker) => worker,
        Err(error) => {
            drain(stop, &[&first]);
            return Err(error);
        }
    };
    let result = loop {
        if peer_exited() {
            break Ok(());
        }
        let now = Instant::now();
        if first_progress.expired(now, IN_FLIGHT_TIMEOUT)
            || second_progress.expired(now, IN_FLIGHT_TIMEOUT)
        {
            break Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Native Messaging frame made no I/O progress",
            ));
        }
        match completed.recv_timeout(CHECK_INTERVAL) {
            Ok(result) => break result,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                break Err(io::Error::other(
                    "Native Messaging pumps stopped unexpectedly",
                ));
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    };
    drain(stop, &[&first, &second]);
    result
}

/// A refusal remains best-effort. An unresponsive browser must not hold the host open while it
/// receives the denial, even though its output channel was authenticated.
pub fn notify_browser(mut output: File, frame: Value) {
    let Ok(worker) = thread::Builder::new()
        .name("chrome-host-refusal".into())
        .spawn(move || {
            let _ = framing::send(&mut output, &frame, "browser");
        })
    else {
        return;
    };
    let until = Instant::now() + Duration::from_millis(100);
    while !worker.is_finished() && Instant::now() < until {
        thread::sleep(CHECK_INTERVAL);
    }
    drain(Arc::new(AtomicBool::new(false)), &[&worker]);
}

fn start_pump<R, W>(
    (input, output, limit): (R, W, usize),
    stop: Arc<AtomicBool>,
    progress: Arc<FrameProgress>,
    done: mpsc::SyncSender<io::Result<()>>,
) -> io::Result<JoinHandle<()>>
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
{
    thread::Builder::new()
        .name("chrome-host-pump".into())
        .spawn(move || {
            let result = pump(
                Cancellable(input, &stop, &progress),
                Cancellable(output, &stop, &progress),
                limit,
                &progress,
            );
            let _ = done.send(result);
        })
}

fn drain(stop: Arc<AtomicBool>, threads: &[&JoinHandle<()>]) {
    stop.store(true, Ordering::Release);
    let until = Instant::now() + CANCEL_BUDGET;
    loop {
        let mut done = true;
        for worker in threads.iter().filter(|worker| !worker.is_finished()) {
            done = false;
            // SAFETY: The JoinHandle holds a live Windows thread object. Only synchronous I/O
            // pending on this exact pump is cancelled.
            let _ = unsafe { CancelSynchronousIo(HANDLE(worker.as_raw_handle())) };
        }
        if done || Instant::now() >= until {
            return;
        }
        thread::sleep(CHECK_INTERVAL);
    }
}

fn pump(
    mut input: impl Read,
    mut output: impl Write,
    limit: usize,
    progress: &FrameProgress,
) -> io::Result<()> {
    while let Some(body) = framing::read(&mut input, limit)? {
        framing::write(&mut output, &body, limit)?;
        progress.complete();
    }
    Ok(())
}

struct Cancellable<'a, T>(T, &'a AtomicBool, &'a FrameProgress);

impl<T> Cancellable<'_, T> {
    fn inner(&mut self) -> io::Result<&mut T> {
        if self.1.load(Ordering::Acquire) {
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        Ok(&mut self.0)
    }
}

impl<T: Read> Read for Cancellable<'_, T> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let count = self.inner()?.read(bytes)?;
        self.2.bytes(count, Instant::now());
        Ok(count)
    }
}

impl<T: Write> Write for Cancellable<'_, T> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let count = self
            .inner()?
            .write(&bytes[..bytes.len().min(WRITE_SLICE)])?;
        self.2.bytes(count, Instant::now());
        Ok(count)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.inner()?.flush()
    }
}
