use std::{
    io,
    os::windows::process::CommandExt,
    path::Path,
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use ai_win_core::supervisor::broker::{BROKER_ENV, BROKER_EXE, broker_args, pipe_name};
use windows::{
    Win32::{
        Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom},
        System::{Pipes::WaitNamedPipeW, Threading::CREATE_NO_WINDOW},
    },
    core::HSTRING,
};

use super::process::{Process, fixed_member};

pub(super) struct Broker(Child);

pub(super) fn fresh_pipe() -> io::Result<String> {
    let mut random = [0; 16];
    // SAFETY: Uses the system RNG and supplies an initialized, writable output buffer.
    unsafe { BCryptGenRandom(None, &mut random, BCRYPT_USE_SYSTEM_PREFERRED_RNG).ok()? };
    Ok(pipe_name(random))
}

impl Broker {
    pub fn launch(install: &Path, service: &Process, pipe: &str) -> io::Result<Self> {
        let image = fixed_member(install, Path::new(BROKER_EXE))?;
        let created = service.created()?;
        // The shell creates this process directly, outside the Job assigned only to Node.
        let mut broker = Self(
            Command::new(&image)
                .args(broker_args(service.pid, created, pipe))
                .env_remove(BROKER_ENV)
                .current_dir(install)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW.0)
                .spawn()?,
        );
        let process = Process::existing(broker.0.id())?;
        if !broker.alive() || process.image()? != image || service.job_contains(&process)? {
            return Err(io::Error::other("Sandbox broker identity check failed"));
        }
        Ok(broker)
    }

    pub fn alive(&mut self) -> bool {
        self.0.try_wait().is_ok_and(|status| status.is_none())
    }

    pub fn wait_ready(&mut self, pipe: &str, timeout: Duration) -> io::Result<()> {
        let pipe = HSTRING::from(pipe);
        let until = Instant::now() + timeout;
        while self.alive() && Instant::now() < until {
            // SAFETY: The pipe name is NUL-terminated and owned for the duration of the call.
            // Waiting for availability does not consume a wrapper request.
            if unsafe { WaitNamedPipeW(&pipe, 50) }.as_bool() && self.alive() {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(10));
        }
        if self.alive() {
            Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Sandbox broker did not listen",
            ))
        } else {
            Err(io::Error::other("Sandbox broker exited before startup"))
        }
    }
}

impl Drop for Broker {
    fn drop(&mut self) {
        // The service's exit signals the broker to perform its own guardian cleanup.
        let until = Instant::now() + Duration::from_secs(2);
        while self.alive() && Instant::now() < until {
            thread::sleep(Duration::from_millis(25));
        }
        if self.alive() {
            let _ = self.0.kill();
        }
        let _ = self.0.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cryptographic_pipe_names_use_distinct_local_endpoints() {
        let first = fresh_pipe().unwrap();
        let second = fresh_pipe().unwrap();
        assert_ne!(first, second);
        assert_eq!(first.len(), r"\\.\pipe\atd-sandbox-broker-".len() + 32);
    }

    #[test]
    fn an_early_helper_exit_refuses_to_release_the_suspended_service() {
        let child = Command::new(std::env::current_exe().unwrap())
            .arg("--list")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW.0)
            .spawn()
            .unwrap();
        let mut fixture = Broker(child);
        let error = fixture
            .wait_ready(&fresh_pipe().unwrap(), Duration::from_secs(5))
            .unwrap_err();
        assert_eq!(error.to_string(), "Sandbox broker exited before startup");
    }
}
