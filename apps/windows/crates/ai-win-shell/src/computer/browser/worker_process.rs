use super::{
    addon_installs::Install,
    attestation::Payload,
    mcp_protocol::{INIT_PROTOCOL, read_line, valid_capabilities, valid_initial_response},
    node_process::{Node, Transport},
    socket::Socket,
};
use serde_json::{Value, json};
use std::{
    io::{self, BufReader, BufWriter, Write},
    net::SocketAddr,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender},
    },
    thread,
    time::{Duration, Instant},
};
#[derive(Clone, Copy)]
pub(super) enum Tool {
    ListPages,
    Observe,
    Press,
    Scroll,
    Wait,
    Navigate,
    Select,
    OpenPage,
}
impl Tool {
    fn name(self) -> &'static str {
        match self {
            Self::ListPages => "list_pages",
            Self::Observe => "observe",
            Self::Press => "press",
            Self::Scroll => "scroll",
            Self::Wait => "wait",
            Self::Navigate => "navigate",
            Self::Select => "select",
            Self::OpenPage => "open_page",
        }
    }
}

pub(super) struct Worker {
    child: Node,
    _scratch: tempfile::TempDir,
    _payload: Payload,
    send: SyncSender<Value>,
    replies: Receiver<io::Result<Value>>,
    next_id: u64,
    failed: bool,
    pub stamp: String,
    pub socket: SocketAddr,
    pub instance: u64,
}

#[derive(Debug)]
pub(super) struct Failure {
    pub message: &'static str,
    /// The JSON-RPC request may have already reached the worker.
    pub uncertain: bool,
}

impl Worker {
    pub(super) fn start(
        install: Install,
        socket: Socket,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Self, Failure> {
        let unavailable = Failure {
            message: "The browser add-on did not start",
            uncertain: false,
        };
        let scratch = tempfile::Builder::new()
            .prefix("atd-browser-worker-")
            .tempdir()
            .map_err(|_| Failure { ..unavailable })?;
        std::fs::create_dir(scratch.path().join("resources"))
            .map_err(|_| Failure { ..unavailable })?;
        let (child, input, output) = Node::start(
            &install,
            Transport::Managed(&socket.url),
            scratch.path(),
            stopped,
        )
        .map_err(|_| Failure { ..unavailable })?;
        let (send, outgoing) = mpsc::sync_channel::<Value>(1);
        let (incoming, replies) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut writer = BufWriter::new(input);
            while let Ok(value) = outgoing.recv() {
                let result = serde_json::to_writer(&mut writer, &value)
                    .map_err(io::Error::other)
                    .and_then(|()| writer.write_all(b"\n"))
                    .and_then(|()| writer.flush());
                if result.is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || {
            let mut reader = BufReader::new(output);
            loop {
                let result = read_line(&mut reader);
                let closed = result.is_err();
                if incoming.send(result).is_err() || closed {
                    break;
                }
            }
        });
        static INSTANCES: AtomicU64 = AtomicU64::new(1);
        let mut worker = Self {
            child,
            _scratch: scratch,
            _payload: install.payload,
            send,
            replies,
            next_id: 1,
            failed: false,
            stamp: install.stamp,
            socket: socket.address,
            instance: INSTANCES.fetch_add(1, Ordering::Relaxed),
        };
        let initialized = worker.exchange(
            "initialize",
            json!({
                "protocolVersion":INIT_PROTOCOL,
                "capabilities":{},
                "clientInfo":{"name":"Atd","version":"1"}
            }),
            Duration::from_secs(3),
            stopped,
        )?;
        if !valid_initial_response(&initialized) {
            return Err(unavailable);
        }
        worker
            .send
            .try_send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .map_err(|_| Failure { ..unavailable })?;
        let report = worker.exchange(
            "tools/call",
            json!({"name":"capabilities","arguments":{}}),
            Duration::from_secs(3),
            stopped,
        )?;
        if !valid_capabilities(&report["structuredContent"]) {
            return Err(unavailable);
        }

        Ok(worker)
    }

    pub(super) fn alive(&mut self) -> bool {
        !self.failed && self.child.alive()
    }

    pub(super) fn call(
        &mut self,
        tool: Tool,
        args: Value,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Failure> {
        let timeout = if matches!(tool, Tool::Wait) {
            Duration::from_millis(args["timeoutMs"].as_u64().unwrap_or(0).min(60_000) + 2000)
        } else {
            Duration::from_secs(12)
        };
        let report = self.exchange(
            "tools/call",
            json!({"name":tool.name(),"arguments":args}),
            timeout,
            stopped,
        )?;
        let value = &report["structuredContent"];
        if value["ok"].is_boolean() && value["dispatched"].is_boolean() {
            return Ok(value.clone());
        }
        self.failed = true;
        self.stop();
        Err(Failure {
            message: "The browser add-on sent an invalid tool result",
            uncertain: true,
        })
    }

    fn exchange(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Failure> {
        if stopped() || !self.alive() {
            return Err(Failure {
                message: "The browser add-on is unavailable or cancelled",
                uncertain: false,
            });
        }
        let id = self.next_id;
        self.next_id += 1;
        let request = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        // MCP's initialized notification and first request share this bounded, ordered writer.
        let deadline = Instant::now() + timeout;
        let mut pending = request;
        loop {
            match self.send.try_send(pending) {
                Ok(()) => break,
                Err(mpsc::TrySendError::Full(value)) if !stopped() && Instant::now() < deadline => {
                    pending = value;
                    thread::sleep(Duration::from_millis(15));
                }
                Err(_) => {
                    self.failed = true;
                    self.stop();
                    return Err(Failure {
                        message: "The browser add-on request channel stopped",
                        uncertain: false,
                    });
                }
            }
        }
        loop {
            if stopped() || Instant::now() >= deadline {
                break;
            }
            match self.replies.recv_timeout(Duration::from_millis(30)) {
                Ok(Ok(reply)) if !stopped() && reply["jsonrpc"] == "2.0" && reply["id"] == id => {
                    if let Some(result) = reply.get("result").filter(|result| result.is_object()) {
                        return Ok(result.clone());
                    }
                    break;
                }
                Ok(Ok(reply))
                    if reply["jsonrpc"] == "2.0"
                        && reply.get("id").is_none()
                        && reply["method"]
                            .as_str()
                            .is_some_and(|method| method.starts_with("notifications/")) => {}
                Err(RecvTimeoutError::Timeout) => {}
                _ => break,
            }
        }
        self.failed = true;
        self.stop();
        Err(Failure {
            message: "The browser add-on stopped before confirming the request",
            uncertain: true,
        })
    }

    fn stop(&mut self) {
        self.child.stop();
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.stop();
    }
}
