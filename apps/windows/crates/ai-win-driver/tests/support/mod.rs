mod button_edge;
pub mod fixture;
mod grants;
mod input_controls;
mod input_fixture;
mod process;
mod semantic_fixture;
mod uia_password;

use ai_win_driver_kit::*;
pub use process::FixtureGrant;
use process::Process;
use std::{
    io::{self, Write},
    path::Path,
    process::ExitStatus,
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

pub struct Worker {
    process: Process,
    input: Option<io::PipeWriter>,
    pub stderr: io::PipeReader,
    next_id: i64,
    output: Receiver<io::Result<Option<DriverOutgoing>>>,
}

impl Worker {
    pub fn spawn(grant: Option<(DriverTarget, bool)>) -> io::Result<Self> {
        Self::start(
            Path::new(env!("CARGO_BIN_EXE_atd-computer-driver")),
            grant.map(|(target, foreground)| FixtureGrant::new(target, foreground)),
            true,
        )
    }

    pub fn spawn_staged(grant: Option<(DriverTarget, bool)>, restricted: bool) -> io::Result<Self> {
        Self::spawn_staged_with(
            grant.map(|(target, foreground)| FixtureGrant::new(target, foreground)),
            restricted,
        )
    }

    pub fn spawn_staged_with(grant: Option<FixtureGrant>, restricted: bool) -> io::Result<Self> {
        let driver = std::env::current_exe()?.with_file_name("atd-computer-driver.exe");
        Self::start(&driver, grant, restricted)
    }

    fn start(path: &Path, grant: Option<FixtureGrant>, restricted: bool) -> io::Result<Self> {
        let (process, stdin, mut stdout, stderr) = Process::spawn(path, grant, restricted)?;
        let (frames, output) = mpsc::channel();
        thread::spawn(move || {
            loop {
                let packet = read_frame(&mut stdout);
                let terminal = !matches!(packet, Ok(Some(_)));
                if frames.send(packet).is_err() || terminal {
                    break;
                }
            }
        });
        Ok(Self {
            process,
            input: Some(stdin),
            stderr,
            next_id: 1,
            output,
        })
    }

    pub fn pid(&self) -> u32 {
        self.process.pid()
    }

    pub fn ready(&mut self) -> DriverHello {
        match self.read() {
            DriverOutgoing::Event {
                event: DriverEvent::Ready(hello),
            } => hello,
            event => panic!("expected ready, got {event:?}"),
        }
    }

    pub fn send(&mut self, request: DriverRequest) -> i64 {
        let id = self.next_id;
        self.next_id += 1;
        write_frame(
            self.input.as_mut().unwrap(),
            &DriverRequestFrame { id, request },
        )
        .unwrap();
        id
    }

    pub fn response(&mut self) -> DriverResponseFrame {
        match self.read() {
            DriverOutgoing::Response { response } => response,
            event => panic!("expected response, got {event:?}"),
        }
    }

    pub fn call(&mut self, request: DriverRequest) -> DriverResponseFrame {
        let id = self.send(request);
        let response = self.response();
        assert_eq!(response.id, id);
        response
    }

    pub fn read(&mut self) -> DriverOutgoing {
        self.read_next()
            .unwrap()
            .expect("expected a frame on driver stdout")
    }

    pub fn read_next(&mut self) -> io::Result<Option<DriverOutgoing>> {
        self.output
            .recv_timeout(Duration::from_secs(12))
            .map_err(io::Error::other)?
    }

    pub fn raw(&mut self, buffer: &[u8]) {
        let stdin = self.input.as_mut().unwrap();
        stdin.write_all(buffer).unwrap();
        stdin.flush().unwrap();
    }

    pub fn drop_input(&mut self) {
        self.input.take();
    }

    pub fn close(&mut self) {
        self.drop_input();
        assert!(self.wait(Duration::from_secs(5)).success());
    }

    pub fn wait(&mut self, timeout: Duration) -> ExitStatus {
        let until = Instant::now() + timeout;
        loop {
            if let Some(status) = self.process.try_wait().unwrap() {
                return status;
            }
            assert!(
                Instant::now() < until,
                "worker did not exit before the deadline"
            );
            thread::sleep(Duration::from_millis(15));
        }
    }
}
