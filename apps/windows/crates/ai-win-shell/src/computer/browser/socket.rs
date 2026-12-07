use super::{
    endpoint_marker::marker_socket,
    listener,
    managed_chrome::{Browser, lock_held},
    paths::fixed_file,
};
use reqwest::blocking::Client;
use serde_json::Value;
use std::{
    io::Read,
    net::SocketAddr,
    path::Path,
    thread,
    time::{Duration, Instant},
};

pub(super) struct Socket {
    pub url: String,
    pub address: SocketAddr,
}

impl Browser {
    pub(super) fn socket(
        &self,
        profile: &Path,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Socket, String> {
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            if stopped() || !self.live() {
                return Err("The managed browser stopped".into());
            }
            if let Ok(socket) = self.verified_socket(profile) {
                return Ok(socket);
            }
            if Instant::now() >= deadline {
                return Err(
                    "The managed browser did not open a verifiable debugging endpoint".into(),
                );
            }
            thread::sleep(Duration::from_millis(45));
        }
    }

    fn verified_socket(&self, profile: &Path) -> Result<Socket, String> {
        if !lock_held(profile).unwrap_or(false) {
            return Err("The Chromium profile does not have its process lock".into());
        }
        let mut marker = String::new();
        fixed_file(&profile.join("DevToolsActivePort"))
            .and_then(|file| file.take(1025).read_to_string(&mut marker))
            .map_err(|_| "The managed browser endpoint marker is unavailable")?;
        let (socket, address) =
            marker_socket(&marker).ok_or("The managed browser endpoint marker is invalid")?;
        let owns = || self.owns_socket(address);
        if !owns() {
            return Err("The browser process does not own its debugging listener".into());
        }
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_millis(500))
            .build()
            .map_err(|_| "The local browser probe could not start")?;
        let response = client
            .get(format!("http://{address}/json/version"))
            .send()
            .and_then(|response| response.error_for_status())
            .map_err(|_| "The browser debugging listener did not answer")?;
        let version: Value = serde_json::from_reader(response.take(4096))
            .map_err(|_| "The browser debugging listener replied with invalid data")?;
        if version["webSocketDebuggerUrl"] != socket || !owns() {
            return Err("The managed browser endpoint has changed".into());
        }
        Ok(Socket {
            url: socket,
            address,
        })
    }

    pub(super) fn owns_socket(&self, address: SocketAddr) -> bool {
        self.live() && listener::owns(address, self.pid)
    }
}
