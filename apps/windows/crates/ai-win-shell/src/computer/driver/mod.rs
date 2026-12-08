mod process;
#[cfg(test)]
mod tests;
use ai_win_driver_kit::computer::completion;
use ai_win_driver_kit::*;
use process::Child;
use std::{
    sync::{
        Arc,
        mpsc::{self, Receiver, Sender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub(crate) struct Driver {
    child: Option<Child>,
    tx: Option<Sender<DriverRequestFrame>>,
    rx: Receiver<DriverOutgoing>,
    threads: Vec<JoinHandle<()>>,
    next: i64,
    pub hello: DriverHello,
}

fn failed() -> DriverFailure {
    DriverFailure::new(
        DriverRefusalCode::CapabilityUnavailable,
        "The Windows driver stopped or is unavailable.",
    )
}

pub(super) struct Grant<'a> {
    pub window: &'a super::apps::target::Window,
    pub expires_filetime: u64,
    pub foreground: bool,
}

impl Driver {
    pub fn start(
        generation: u64,
        grant: Option<Grant<'_>>,
        stop: &dyn Fn() -> bool,
    ) -> Result<Self, DriverFailure> {
        if stop() {
            return Err(DriverFailure::new(
                DriverRefusalCode::Cancelled,
                "The request was stopped.",
            ));
        }
        let (child, mut input, mut output) =
            Child::spawn(generation, grant).map_err(|_| failed())?;
        let (tx, work) = mpsc::channel::<DriverRequestFrame>();
        let (messages, rx) = mpsc::sync_channel(4);
        let reader = thread::Builder::new()
            .name("computer-driver-reader".into())
            .spawn(move || {
                while let Ok(Some(frame)) = read_frame::<DriverOutgoing>(&mut output) {
                    if messages.try_send(frame).is_err() {
                        break;
                    }
                }
            })
            .map_err(|_| failed())?;
        let writer = thread::Builder::new()
            .name("computer-driver-writer".into())
            .spawn(move || {
                while let Ok(frame) = work.recv() {
                    if write_frame(&mut input, &frame).is_err() {
                        break;
                    }
                }
            })
            .map_err(|_| failed())?;
        let mut driver = Self {
            child: Some(child),
            tx: Some(tx),
            rx,
            threads: vec![reader, writer],
            next: 0,
            hello: DriverHello {
                protocol_version: 0,
                generation: 0,
                attributed_bundle_id: None,
                capabilities: vec![],
            },
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        let DriverOutgoing::Event {
            event: DriverEvent::Ready(hello),
        } = driver.recv(&|| stop() || Instant::now() >= deadline)?
        else {
            return Err(failed());
        };
        if hello.protocol_version != PROTOCOL_VERSION || hello.generation != generation {
            return Err(failed());
        }
        driver.hello = hello;
        Ok(driver)
    }
    pub fn preview_guard(&self) -> Option<Arc<dyn Fn() -> bool + Send + Sync>> {
        self.child.as_ref()?.preview_guard()
    }

    pub fn allow_foreground(&self) -> bool {
        self.child.as_ref().is_some_and(Child::allow_foreground)
    }

    pub fn running(&self) -> bool {
        self.child
            .as_ref()
            .is_some_and(|child| !child.exited(0) && child.granted())
    }
    pub fn available(&self, key: &str) -> bool {
        self.hello
            .capabilities
            .iter()
            .any(|cap| cap.name == key && cap.available)
    }
    fn recv(&mut self, stop: &dyn Fn() -> bool) -> Result<DriverOutgoing, DriverFailure> {
        loop {
            if stop() {
                self.stop();
                return Err(DriverFailure::new(
                    DriverRefusalCode::Cancelled,
                    "The request was stopped.",
                ));
            }
            match self.rx.recv_timeout(Duration::from_millis(10)) {
                Ok(value) => return Ok(value),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => {
                    self.stop();
                    return Err(failed());
                }
            }
        }
    }
    pub fn call(
        &mut self,
        request: DriverRequest,
        stop: &dyn Fn() -> bool,
    ) -> Result<DriverResult, DriverFailure> {
        if stop() {
            return Err(DriverFailure::new(
                DriverRefusalCode::Cancelled,
                "The request was stopped.",
            ));
        }
        let writing = matches!(request, DriverRequest::Perform(_));
        self.next += 1;
        let id = self.next;
        self.tx
            .as_ref()
            .ok_or_else(failed)?
            .send(DriverRequestFrame { id, request })
            .map_err(|_| failed())?;
        let revoked = || stop() || self.child.as_ref().is_none_or(|child| !child.granted());
        let completion = completion::wait(&self.rx, id, writing, &revoked, || {
            self.next += 1;
            self.tx
                .as_ref()?
                .send(DriverRequestFrame {
                    id: self.next,
                    request: DriverRequest::Cancel(DriverCancelRequest { cancel_id: id }),
                })
                .ok()?;
            Some(self.next)
        });
        match completion {
            completion::Completion::Settled(result) => result,
            completion::Completion::TerminateWorker(result) => {
                // A provider can block in UIA or PrintWindow. The caller keeps its device
                // lease until the original worker is signalled and both pipe threads finish.
                self.stop();
                result
            }
        }
    }
    fn stop(&mut self) {
        self.tx.take();
        if let Some(child) = self.child.take() {
            child.revoke();
            child.exited(100);
            drop(child)
        }
        for io in self.threads.drain(..) {
            let _ = io.join();
        }
    }
}
impl Drop for Driver {
    fn drop(&mut self) {
        self.stop()
    }
}
