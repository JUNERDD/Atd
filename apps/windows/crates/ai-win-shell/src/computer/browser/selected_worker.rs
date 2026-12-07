use super::{
    addon_installs, listener,
    node_process::{Node, Transport},
    owner,
};
use serde_json::Value;
use std::{
    io::{self, BufRead, BufReader, PipeWriter, Read, Write},
    net::SocketAddr,
    thread,
};
use tokio::sync::oneshot;

const MAX_LINE: u64 = 1_700_001;

pub(crate) fn available() -> bool {
    owner().is_some_and(|owner| owner.availability.lock().is_ok_and(|status| status.addon))
}

pub(crate) struct Prepared(addon_installs::Install);

pub(crate) fn prepare() -> Result<Prepared, String> {
    let owner = owner().ok_or("The computer-browser add-on is unavailable")?;
    addon_installs::installed(&owner.api, &owner.data).map(Prepared)
}

pub(crate) struct Session {
    node: Node,
    _input: PipeWriter,
    _install: Prepared,
    _scratch: tempfile::TempDir,
}

impl Prepared {
    pub(crate) fn start(
        self,
        url: &str,
        command: &Value,
        stopped: &dyn Fn() -> bool,
    ) -> io::Result<(Session, oneshot::Receiver<io::Result<Value>>)> {
        let scratch = tempfile::Builder::new()
            .prefix("atd-selected-worker-")
            .tempdir()?;
        let (node, mut input, output) =
            Node::start(&self.0, Transport::Selected(url), scratch.path(), stopped)?;
        let bytes = serde_json::to_vec(command)?;
        if bytes.len() > 256 || stopped() {
            return Err(io::ErrorKind::Interrupted.into());
        }
        input.write_all(&bytes)?;
        input.write_all(b"\n")?;
        input.flush()?;
        let (tx, rx) = oneshot::channel();
        thread::Builder::new()
            .name("selected-worker-result".into())
            .spawn(move || {
                let mut reader = BufReader::new(output);
                let mut line = Vec::new();
                let result = (&mut reader)
                    .take(MAX_LINE + 1)
                    .read_until(b'\n', &mut line)
                    .and_then(|size| {
                        if size as u64 > MAX_LINE || line.last() != Some(&b'\n') {
                            return Err(io::ErrorKind::InvalidData.into());
                        }
                        serde_json::from_slice(&line).map_err(io::Error::other)
                    });
                let _ = tx.send(result);
            })?;
        Ok((
            Session {
                node,
                _input: input,
                _install: self,
                _scratch: scratch,
            },
            rx,
        ))
    }
}

impl Session {
    pub(crate) fn owns(&self, client: SocketAddr, server: SocketAddr) -> bool {
        self.node.alive() && listener::connected(client, server, self.node.pid())
    }
}
